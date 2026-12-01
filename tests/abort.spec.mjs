import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

const close = async app => {
  if (!app) return
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
  await app.close().catch(() => {})
}

for (const via of ['rpc', 'escape']) test(`stop via ${via} during asynchronous input preflight prevents the cancelled prompt from starting later`, async () => {
  const fixture = await createFixture()
  let app
  try {
    await writeFile(join(fixture.agentDir, 'extensions/slow-input.ts'), `import {access,writeFile} from 'node:fs/promises'
export default function(pi) {
  pi.on('input', async (event,ctx) => {
    if(event.text !== 'slow preflight stop') return
    await writeFile(ctx.cwd+'/preflight-entered','waiting')
    while(true) { try { await access(ctx.cwd+'/release-preflight'); break } catch {} await new Promise(r=>setTimeout(r,25)) }
    return {action:'continue'}
  })
}`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const handle = await page.evaluate(async () => (await window.desktop.snapshot()).handle)
    const before = fixture.requests.length
    await page.evaluate(handle => {
      window.cancelTrace = []
      window.desktop.onEvent(e => { if (e.desktopSession === handle && ['agent_start', 'agent_settled', 'auto_retry_start', 'auto_retry_end'].includes(e.type)) window.cancelTrace.push(e) })
    }, handle)
    if (via === 'escape') {
      await page.getByRole('textbox', { name: 'Message Pi' }).fill('slow preflight stop')
      await page.keyboard.press('Enter')
    } else await page.evaluate(handle => {
      window.pendingPreflight = window.desktop.command('prompt', { message: 'slow preflight stop' }, handle).then(result => ({ result }), error => ({ error: String(error) }))
    }, handle)
    await expect.poll(() => readFile(join(fixture.workspace, 'preflight-entered'), 'utf8').catch(() => '')).toBe('waiting')
    // Same native command sequence as Escape/Stop, with an observed abort ACK
    // before allowing the blocked asynchronous preflight to resume.
    if (via === 'escape') {
      await page.keyboard.press('Escape')
      // Read-only, bypass-queue round trips let the preceding Esc IPC/ACK
      // chain drain while the original native input remains held at its gate.
      await page.evaluate(async handle => {
        await window.desktop.command('get_session_stats', {}, handle)
        await window.desktop.command('get_session_stats', {}, handle)
      }, handle)
    } else await page.evaluate(async handle => {
      await window.desktop.command('clear_queue', {}, handle)
      await window.desktop.command('abort', {}, handle)
    }, handle)
    await writeFile(join(fixture.workspace, 'release-preflight'), '')
    const result = via === 'rpc' ? await page.evaluate(() => window.pendingPreflight) : 'Esc'
    if (via === 'escape') await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.desktop.runningSessions().then(s => s[0].status))).toBe('active')
    const trace = await page.evaluate(() => window.cancelTrace.map(e => ({ type: e.type, aborted: e.aborted })))
    expect(fixture.requests.length, JSON.stringify({ result, trace })).toBe(before)
    await page.evaluate(handle => window.desktop.command('prompt', { message: 'User explicitly continues' }, handle), handle)
    await expect.poll(() => fixture.requests.length).toBe(before + 1)
    await expect.poll(() => page.evaluate(() => window.desktop.runningSessions().then(s => s[0].status))).toBe('active')
  } finally {
    await writeFile(join(fixture.workspace, 'release-preflight'), '').catch(() => {})
    await close(app)
    await fixture.dispose()
  }
})

for (const type of ['steer', 'follow_up']) test(`abort also discards a delayed ${type} that finishes input preprocessing after queue clearing`, async () => {
  const fixture = await createFixture()
  let app
  try {
    await writeFile(join(fixture.agentDir, 'extensions/slow-queue.ts'), `import {access,writeFile} from 'node:fs/promises'
export default function(pi) {
  pi.on('input', async (event,ctx) => {
    if(event.text !== 'cancelled queue input') return
    await writeFile(ctx.cwd+'/queue-entered','waiting')
    while(true) { try { await access(ctx.cwd+'/release-queue'); break } catch {} await new Promise(r=>setTimeout(r,25)) }
    return {action:'continue'}
  })
}`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const handle = await page.evaluate(async () => (await window.desktop.snapshot()).handle)
    await page.evaluate(({type,handle}) => { window.pendingQueue = window.desktop.command(type,{message:'cancelled queue input'},handle) }, {type,handle})
    await expect.poll(() => readFile(join(fixture.workspace, 'queue-entered'), 'utf8').catch(() => '')).toBe('waiting')
    await page.evaluate(async handle => { await window.desktop.command('clear_queue',{},handle); await window.desktop.command('abort',{},handle) },handle)
    await writeFile(join(fixture.workspace, 'release-queue'),'')
    await page.evaluate(() => window.pendingQueue)
    const queued = await page.evaluate(async handle => (await window.desktop.snapshot(handle)).queued,handle)
    expect(queued).toEqual({steering:[],followUp:[]})
    await page.evaluate(handle => window.desktop.command('prompt',{message:'Explicit next run'},handle),handle)
    await expect.poll(() => page.evaluate(() => window.desktop.runningSessions().then(s=>s[0].status))).toBe('active')
    expect(JSON.stringify(fixture.requests.at(-1).messages)).not.toContain('cancelled queue input')
  } finally {
    await writeFile(join(fixture.workspace,'release-queue'),'').catch(()=>{})
    await close(app)
    await fixture.dispose()
  }
})

test('Escape stops a stalled provider stream and does not resume when the connection recovers', async () => {
  let release, entered
  const blocked = new Promise(resolve => { release = resolve }), ready = new Promise(resolve => { entered = resolve })
  const fixture = await createFixture({ beforeFinalChunk: async text => {
    if (!text?.includes('stalled network stop')) return
    entered(); await blocked
  } })
  let app
  try {
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow(), input = page.getByRole('textbox', { name: 'Message Pi' })
    await expect(input).toBeVisible()
    await page.evaluate(() => {
      window.lastSettled = undefined
      window.desktop.onEvent(e => { if (e.type === 'agent_settled') window.lastSettled = e })
    })
    await input.fill('stalled network stop'); await input.press('Enter'); await ready
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
    expect(await page.evaluate(() => window.lastSettled?.aborted)).toBe(true)
    const stoppedAt = fixture.requests.length
    release()
    await page.waitForTimeout(250)
    expect(fixture.requests).toHaveLength(stoppedAt)
    await input.fill('Explicit continuation after restored stream'); await input.press('Enter')
    await expect.poll(() => fixture.requests.length).toBe(stoppedAt + 1)
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
  } finally {
    release(); await close(app); await fixture.dispose()
  }
})

test('Escape cancels native network backoff and does not retry until the user explicitly continues', async () => {
  let networkBad = true
  const fixture = await createFixture({ completion: body => {
    const text = JSON.stringify(body.messages.filter(m => m.role === 'user').at(-1)?.content)
    return networkBad && text.includes('network retry stop') ? { error: 'Connection lost: temporary upstream server error' } : undefined
  } })
  let app
  try {
    const settingsPath = join(fixture.agentDir, 'settings.json')
    const settings = JSON.parse(await readFile(settingsPath, 'utf8'))
    settings.retry = { enabled: true, maxRetries: 3, baseDelayMs: 700, maxAgentDelayMs: 700, provider: { maxRetries: 0 } }
    await writeFile(settingsPath, JSON.stringify(settings))
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow(), input = page.getByRole('textbox', { name: 'Message Pi' })
    await expect(input).toBeVisible()
    await page.evaluate(() => {
      window.retryTrace = []
      window.desktop.onEvent(e => { if (['auto_retry_start', 'auto_retry_end', 'agent_start', 'agent_settled'].includes(e.type)) window.retryTrace.push(e) })
    })
    await input.fill('network retry stop')
    await input.press('Enter')
    await expect.poll(() => page.evaluate(() => window.retryTrace.some(e => e.type === 'auto_retry_start'))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
    const stoppedAt = fixture.requests.length
    networkBad = false // The local provider now represents a restored connection.
    await page.waitForTimeout(1700) // Longer than two full configured backoff periods.
    expect(fixture.requests).toHaveLength(stoppedAt)
    expect(await page.evaluate(() => window.retryTrace.filter(e => e.type === 'agent_settled').at(-1)?.aborted)).toBe(true)
    await input.fill('User explicitly continues after switching network')
    await input.press('Enter')
    await expect.poll(() => fixture.requests.length).toBe(stoppedAt + 1)
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
  } finally {
    await close(app)
    await fixture.dispose()
  }
})
