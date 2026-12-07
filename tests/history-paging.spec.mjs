import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { discoverPi } from '../src/main/minimal/runtime.ts'
import { createFixture } from './fixture.mjs'

async function launch(f) {
  return electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: f.env })
}
async function close(app, f) {
  if (app) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
    await app.close().catch(() => {})
  }
  await f.dispose()
}
const sha = value => createHash('sha256').update(value).digest('hex')

test('paged tool history keeps outputs folded, preserves ordinary text and loads oversized details only inside tools', async () => {
  test.setTimeout(120000)
  const f = await createFixture(), installation = await discoverPi()
  let app
  try {
    const prefs = JSON.parse(await readFile(join(f.dataDir, 'preferences.json'), 'utf8'))
    const code = `
      import {pathToFileURL} from 'node:url';
      const {SessionManager}=await import(pathToFileURL(process.argv[1]).href);
      const manager=SessionManager.open(process.argv[2]);
      const usage={input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
      const assistant={role:'assistant',api:'openai-completions',provider:'desktop-test',model:'test-model',usage,stopReason:'toolUse'};
      for(let i=0;i<64;i++){
        manager.appendMessage({...assistant,timestamp:100000+i*2,content:[
          {type:'thinking',thinking:'Short reasoning',...(i===52?{thinkingSignature:'s'.repeat(200000)}:{})},
          {type:'toolCall',id:'history-call-'+i,name:i===51?'write':'read',arguments:{path:'file-'+i+'.txt',...(i===51?{content:'w'.repeat(100000)}:{})}}
        ]});
        manager.appendMessage({role:'toolResult',toolCallId:'history-call-'+i,toolName:i===51?'write':'read',isError:false,timestamp:100001+i*2,
          content:[{type:'text',text:'TOOL_OUTPUT_'+i+' '+(i===50?'x'.repeat(12000):i===55?'z'.repeat(100000):'native output')}]});
      }
      manager.appendMessage({...assistant,timestamp:200000,stopReason:'stop',content:[{type:'text',text:'HISTORY_FINAL'}]});
    `
    await promisify(execFile)(installation.node, ['--input-type=module', '-e', code, installation.sdk, prefs.activeSession], { env: f.env, maxBuffer: 1024 * 1024 })
    const original = await readFile(prefs.activeSession)
    app = await launch(f)
    const page = await app.firstWindow()
    await expect(page.getByText('HISTORY_FINAL', { exact: true })).toBeAttached()
    const snapshot = await page.evaluate(() => window.desktop.snapshot())
    expect(snapshot.messages).toHaveLength(48)
    expect(snapshot.messages[0].role).toBe('toolResult')
    expect(snapshot.messages.find(m => m.toolCallId === 'history-call-50').desktopDeferred).toBeUndefined()
    expect(snapshot.messages.find(m => m.timestamp === 100104).desktopDeferred).toBeUndefined()
    expect(snapshot.messages.filter(m => m.desktopDeferred)).toHaveLength(2)
    await expect(page.locator('.history-details')).toHaveCount(0)
    await expect(page.locator('.message').filter({ hasText: 'TOOL_OUTPUT_' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Load earlier history', exact: true }).click()
    await expect.poll(async () => Number(await page.locator('.conversation').getAttribute('data-history-start'))).toBeLessThan(snapshot.history.start)
    await expect(page.locator('.message').filter({ hasText: 'TOOL_OUTPUT_' })).toHaveCount(0)
    await expect(page.locator('.history-details')).toHaveCount(0)
    await expect(page.locator('.tool-group')).toHaveCount(1)
    await page.screenshot({ path: 'test-results/history-paging-collapsed-fixed.png' })
    await page.getByRole('button', { name: /^\d+ tool calls$/ }).click()
    await page.getByRole('button', { name: /^read succeeded$/ }).click()
    await expect(page.getByText('Tool call is in earlier history', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /file-55.txt succeeded/ }).click()
    const details = page.locator('.tool-output .history-details')
    await expect(details).toHaveCount(1)
    await expect(details.locator('pre')).toHaveCount(0)
    await details.locator('summary').click()
    await expect(details.locator('pre')).toContainText('TOOL_OUTPUT_55')
    expect((await details.locator('pre').textContent()).length).toBeLessThanOrEqual(65536)
    await details.getByRole('button', { name: 'Next content page' }).click()
    await expect(details.locator('pre')).not.toContainText('TOOL_OUTPUT_55')
    await page.screenshot({ path: 'test-results/history-tool-disclosures-fixed.png' })
    expect(sha(await readFile(prefs.activeSession))).toBe(sha(original))
    expect(f.requests).toHaveLength(1)
  } finally { await close(app, f) }
})

test('large native history opens with bounded pages; images/content/search are lazy and model context stays intact', async () => {
  test.setTimeout(180000)
  const f = await createFixture(), installation = await discoverPi()
  let app
  try {
    const prefsPath = join(f.dataDir, 'preferences.json'), prefs = JSON.parse(await readFile(prefsPath, 'utf8'))
    // Seed with the installed SessionManager, in this test's private agent directory.
    const code = `
      import {pathToFileURL} from 'node:url'; import {crc32,deflateSync} from 'node:zlib';
      const {SessionManager}=await import(pathToFileURL(process.argv[1]).href);
      const manager=SessionManager.open(process.argv[2]);
      const part=(name,data)=>{const type=Buffer.from(name),n=Buffer.alloc(4),c=Buffer.alloc(4);n.writeUInt32BE(data.length);c.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([n,type,data,c]);};
      const width=384,raw=Buffer.alloc((width*3+1)*width);let seed=123;
      for(let y=0;y<width;y++)for(let x=0;x<width*3;x++){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;raw[y*(width*3+1)+1+x]=seed&255;}
      const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(width,4);header[8]=8;header[9]=2;
      const data=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),part('IHDR',header),part('IDAT',deflateSync(raw)),part('IEND',Buffer.alloc(0))]).toString('base64');
      const usage={input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
      for(let i=0;i<128;i++){
        manager.appendMessage({role:'user',timestamp:100000+i*2,content:[{type:'text',text:'HISTORY_USER_'+i},...(i%2===0?[{type:'image',mimeType:'image/png',data}]:[])]});
        manager.appendMessage({role:'assistant',timestamp:100001+i*2,api:'openai-completions',provider:'desktop-test',model:'test-model',usage,stopReason:'stop',content:[{type:'text',text:'HISTORY_ANSWER_'+i}]});
      }
      manager.appendMessage({role:'assistant',timestamp:200000,api:'openai-completions',provider:'desktop-test',model:'test-model',usage,stopReason:'stop',content:[{type:'text',text:'LARGE_CONTENT_START '+ '雪山森林 '.repeat(50000)+' LARGE_CONTENT_END'}]});
    `
    await promisify(execFile)(installation.node, ['--input-type=module', '-e', code, installation.sdk, prefs.activeSession], { env: f.env, maxBuffer: 1024 * 1024 })
    const original = await readFile(prefs.activeSession)
    expect(original.length).toBeGreaterThan(32 * 1024 * 1024)
    const settingsPath = join(f.agentDir, 'settings.json'), settings = JSON.parse(await readFile(settingsPath, 'utf8'))
    settings.compaction.enabled = false
    await writeFile(settingsPath, JSON.stringify(settings))
    const modelsPath = join(f.agentDir, 'models.json'), models = JSON.parse(await readFile(modelsPath, 'utf8'))
    models.providers['desktop-test'].models.forEach(model => { model.input = ['text', 'image']; model.contextWindow = 2000000 })
    await writeFile(modelsPath, JSON.stringify(models))
    app = await launch(f)
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    await expect(page.getByText('HISTORY_ANSWER_127', { exact: true })).toBeAttached()
    const snapshot = await page.evaluate(() => window.desktop.snapshot())
    expect(snapshot.messages.length).toBeLessThanOrEqual(48)
    expect(snapshot.history.total).toBeGreaterThan(250)
    expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThan(600000)
    expect(snapshot.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'image').every(b => !b.data && b.desktopImage.ref)).toBe(true)
    // Reading/decoding images must not send a model request or edit native history.
    const card = page.locator('.image-card-attachment').last()
    await card.scrollIntoViewIfNeeded()
    await expect(card).toBeEnabled()
    await expect(card.locator('img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
    await card.click()
    await expect(page.getByRole('dialog', { name: /^Image:/ }).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await page.keyboard.press('Escape')
    await expect(card).toBeFocused()
    // Large message details are paged rather than hydrating the complete string.
    const details = page.locator('.history-details').last()
    await details.locator('summary').click()
    await expect(details.locator('pre')).toContainText('LARGE_CONTENT_START')
    expect((await details.locator('pre').textContent()).length).toBeLessThanOrEqual(65536)
    await details.getByRole('button', { name: 'Next content page' }).click()
    await expect(details.locator('pre')).not.toContainText('LARGE_CONTENT_START')
    await details.locator('summary').click()
    await page.getByRole('button', { name: 'Load earlier history', exact: true }).click()
    await expect(page.getByText('HISTORY_USER_90', { exact: true })).toBeAttached()
    await page.getByRole('button', { name: 'Return to latest' }).click()
    await page.keyboard.press('Meta+f')
    await page.getByRole('textbox', { name: 'Find in conversation' }).fill('HISTORY_USER_0')
    await expect(page.getByText('HISTORY_USER_0', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Close search' }).click()
    await page.getByRole('button', { name: 'Return to latest' }).click()
    expect(sha(await readFile(prefs.activeSession))).toBe(sha(original))
    expect(f.requests).toHaveLength(1)
    // Native Pi still sends all context, not the Studio viewport's 48-message page.
    const input = page.getByRole('textbox', { name: 'Message Pi' })
    await input.fill('Continue bounded history')
    await input.press('Enter')
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
    await expect.poll(() => f.requests.length).toBe(2)
    const body = f.requests.at(-1)
    expect(JSON.stringify(body.messages)).toContain('HISTORY_USER_0')
    expect(JSON.stringify(body.messages)).toContain('HISTORY_USER_127')
    expect(body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'image_url')).toHaveLength(64)
  } finally { await close(app, f) }
})

test('persisted custom and compacted history pages survive startup hooks, new turns and full app restarts', async () => {
  test.setTimeout(180000)
  const f = await createFixture(), installation = await discoverPi()
  let app
  try {
    const prefs = JSON.parse(await readFile(join(f.dataDir, 'preferences.json'), 'utf8'))
    const code = `
      import {pathToFileURL} from 'node:url';
      const {SessionManager}=await import(pathToFileURL(process.argv[1]).href);
      const manager=SessionManager.open(process.argv[2]);
      const first=manager.appendCustomMessageEntry('persisted-test','PERSISTED_CUSTOM',true);
      for(let i=0;i<120;i++)manager.appendMessage({role:'user',timestamp:10000+i,content:[{type:'text',text:'RESTART_HISTORY_'+i}]});
      manager.appendCompaction('RESTART_CHECKPOINT',first,1000);
    `
    await promisify(execFile)(installation.node, ['--input-type=module', '-e', code, installation.sdk, prefs.activeSession], { env: f.env })
    const settingsPath = join(f.agentDir, 'settings.json'), settings = JSON.parse(await readFile(settingsPath, 'utf8'))
    settings.compaction.enabled = false
    await writeFile(settingsPath, JSON.stringify(settings))
    // Slow session_start exposes a private-channel/readiness race instead of
    // relying on whether a real user's startup hooks happen to finish quickly.
    await writeFile(join(f.agentDir, 'extensions/history-startup.ts'), `export default function(pi) {
      pi.on('session_start', async () => {
        await new Promise(resolve => setTimeout(resolve, 500));
        pi.sendMessage({customType:'startup-test',content:'HISTORY_STARTUP_READY',display:true});
      });
    }`)
    for (let restart = 0; restart < 2; restart++) {
      app = await launch(f)
      const page = await app.firstWindow(), conversation = page.locator('.conversation:visible')
      await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
      await expect(page.getByText('HISTORY_STARTUP_READY', { exact: true }).last()).toBeAttached()
      const snapshot = await page.evaluate(() => window.desktop.snapshot())
      await page.getByRole('button', { name: 'Load earlier history', exact: true }).click()
      await expect.poll(async () => Number(await conversation.getAttribute('data-history-start'))).toBeLessThan(snapshot.history.start)
      await expect(page.getByText(/History changed; return to latest messages/)).toHaveCount(0)
      await page.getByRole('button', { name: 'Return to latest' }).click()
      const input = page.getByRole('textbox', { name: 'Message Pi' })
      await input.fill('Continue after restart ' + restart); await input.press('Enter')
      await expect.poll(() => f.requests.length).toBe(restart + 2)
      await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
      const next = await page.evaluate(() => window.desktop.snapshot())
      expect(next.history.generation).toBe(snapshot.history.generation)
      // Walk all pages in the renderer, not just a direct bridge request.
      let start = next.history.start
      while (start > 0) {
        await page.getByRole('button', { name: 'Load earlier history', exact: true }).click()
        await expect.poll(async () => Number(await conversation.getAttribute('data-history-start'))).toBeLessThan(start)
        start = Number(await conversation.getAttribute('data-history-start'))
        expect(Number(await conversation.getAttribute('data-history-count'))).toBeLessThanOrEqual(192)
      }
      await expect(page.getByText('PERSISTED_CUSTOM', { exact: true })).toBeAttached()
      await expect(page.getByText(/History changed; return to latest messages/)).toHaveCount(0)
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy()))
      await app.close(); app = undefined
    }
  } finally { await close(app, f) }
})

test('paging during a run survives persisted timestamps on streamed extension messages', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let hasTimestampTool = false
  const f = await createFixture({
    completion: body => {
      const text = JSON.stringify(body.messages)
      if (!text.includes('HISTORY_TIMESTAMP_RUN')) return
      hasTimestampTool = body.messages.some(message => message.role === 'tool' && message.tool_call_id === 'timestamp-tool')
      return hasTimestampTool ? { delta: { content: 'HISTORY_TIMESTAMP_DONE' } }
        : { delta: { tool_calls: [{ index: 0, id: 'timestamp-tool', type: 'function',
          function: { name: 'bash', arguments: JSON.stringify({ command: 'printf timestamp-tool-ok' }) } }] }, reason: 'tool_calls' }
    },
    beforeFinalChunk: async () => { if (hasTimestampTool) await gate }
  })
  let app
  try {
    await writeFile(join(f.agentDir, 'extensions/history-timestamps.ts'), `export default function(pi) {
      let running = false;
      pi.on('before_agent_start', event => {
        running = event.prompt?.includes('HISTORY_TIMESTAMP_RUN');
        if (running) return { message: { customType: 'timestamp-fixture', content: 'HISTORY_STREAMED_CUSTOM', display: true } };
      });
      // Native persistence happens after extension + public message_end listeners.
      // Make its timestamp observably different, without editing any SDK state.
      pi.on('message_end', async event => {
        if (event.message.customType === 'timestamp-fixture') await new Promise(resolve => setTimeout(resolve, 40));
      });
      pi.on('turn_end', () => {
        if (running) {
          running = false;
          pi.sendMessage({ customType: 'timestamp-boundary', content: 'HISTORY_BOUNDARY_NOTICE', display: true }, { triggerTurn: false });
        }
      });
    }`)
    app = await launch(f)
    const page = await app.firstWindow(), input = page.getByRole('textbox', { name: 'Message Pi' })
    await expect(input).toBeVisible()
    await input.fill('/long-history'); await input.press('Enter')
    await expect(page.getByText('History item 139', { exact: true })).toBeAttached()
    const snapshot = await page.evaluate(() => window.desktop.snapshot())
    await input.fill('HISTORY_TIMESTAMP_RUN'); await input.press('Enter')
    await expect(page.getByText('HISTORY_BOUNDARY_NOTICE', { exact: true })).toBeAttached()
    await expect(page.getByRole('button', { name: 'Stop generation' })).toBeVisible()
    // No return-to-latest or snapshot retry: the same initial cursor must work.
    const fresh = await page.evaluate(handle => window.desktop.command('desktop_history_page', {}, handle), snapshot.handle)
    expect(fresh.generation).toBe(snapshot.history.generation)
    await page.getByRole('button', { name: 'Load earlier history', exact: true }).click()
    await expect.poll(async () => Number(await page.locator('.conversation:visible').getAttribute('data-history-start'))).toBeLessThan(snapshot.history.start)
    await expect(page.getByText(/History changed; return to latest messages/)).toHaveCount(0)
    release()
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Return to latest' }).click()
    await expect(page.getByText('HISTORY_TIMESTAMP_DONE', { exact: true })).toBeAttached()
  } finally { release(); await close(app, f) }
})

test('opt-in private transcript copy opens in an isolated Studio profile without changing the source', async () => {
  test.skip(!process.env.PI_STUDIO_SESSION_PROBE_COPY, 'Private local evidence only; never a committed fixture')
  const source = process.env.PI_STUDIO_SESSION_PROBE_COPY
  const before = await readFile(source), stamp = await stat(source)
  const f = await createFixture()
  let app
  try {
    const prefsPath = join(f.dataDir, 'preferences.json'), prefs = JSON.parse(await readFile(prefsPath, 'utf8'))
    const newline = before.indexOf(10), header = JSON.parse(before.subarray(0, newline).toString())
    // Copy only: do not load the real project's hooks/extensions or real agent auth.
    header.cwd = f.workspace
    // Keep the copy inside the native workspace session directory, so the real
    // ownership check remains enabled rather than bypassing it for this probe.
    const copy = prefs.activeSession
    await writeFile(copy, Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), before.subarray(newline + 1)]))
    prefs.activeSession = copy
    await writeFile(prefsPath, JSON.stringify(prefs))
    app = await launch(f)
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible({ timeout: 60000 })
    const snapshot = await page.evaluate(() => window.desktop.snapshot())
    expect(snapshot.messages.length).toBeLessThanOrEqual(48)
    expect(snapshot.history.total).toBeGreaterThan(500)
    const bytes = Buffer.byteLength(JSON.stringify(snapshot.messages))
    expect(bytes).toBeLessThan(512 * 1024)
    const conversation = page.locator('.conversation:visible')
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      return (await cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'JSHeapUsedSize').value
    }
    const initialHeap = await heap()
    let start = snapshot.history.start, pages = 1
    while (start > 0) {
      await page.getByRole('button', { name: 'Load earlier history', exact: true }).click()
      await expect.poll(async () => Number(await conversation.getAttribute('data-history-start'))).toBeLessThan(start)
      start = Number(await conversation.getAttribute('data-history-start'))
      expect(Number(await conversation.getAttribute('data-history-count'))).toBeLessThanOrEqual(192)
      pages++
    }
    await page.getByRole('button', { name: 'Return to latest' }).click()
    await expect(conversation).toHaveAttribute('data-history-start', String(snapshot.history.start))
    await expect(conversation).toHaveAttribute('data-history-count', String(snapshot.messages.length))
    const finalHeap = await heap()
    expect(f.requests).toHaveLength(1)
    console.log(JSON.stringify({ privateCopyOpened: true, messages: snapshot.history.total, initialPage: snapshot.messages.length, initialBytes: bytes, pages, initialRendererHeapMiB: initialHeap / 1048576, finalRendererHeapMiB: finalHeap / 1048576 }))
  } finally {
    await close(app, f)
    expect(sha(await readFile(source))).toBe(sha(before))
    expect((await stat(source)).mtimeMs).toBe(stamp.mtimeMs)
  }
})
