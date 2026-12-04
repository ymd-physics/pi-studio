import { test, expect, _electron as electron } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { discoverPi } from '../src/main/minimal/runtime.ts'
import { createFixture } from './fixture.mjs'

test('linked workflow source is folded, searchable and preserved without folding ordinary code answers', async () => {
  const f = await createFixture(), installation = await discoverPi()
  let app
  try {
    const prefs = JSON.parse(await readFile(join(f.dataDir, 'preferences.json'), 'utf8'))
    const code = `
      import {pathToFileURL} from 'node:url';
      const {SessionManager}=await import(pathToFileURL(process.argv[1]).href);
      const manager=SessionManager.open(process.argv[2]);
      const usage={input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
      const assistant={role:'assistant',api:'openai-completions',provider:'desktop-test',model:'test-model',usage,stopReason:'stop'};
      for(let i=0;i<80;i++)manager.appendMessage({role:'user',timestamp:1000+i,content:'Earlier message '+i});
      manager.appendMessage({...assistant,timestamp:2000,stopReason:'toolUse',content:[
        {type:'text',text:'\u0060\u0060\u0060js workflow\\nreturn await runs.run("fixture-check", {});\\n\u0060\u0060\u0060'},
        {type:'toolCall',id:'workflow',name:'subagent',arguments:{workflow:true}}
      ]});
      manager.appendMessage({role:'toolResult',toolCallId:'workflow',toolName:'subagent',isError:false,timestamp:2001,content:'Offline fixture result'});
      manager.appendMessage({...assistant,timestamp:2002,content:[
        {type:'text',text:'\u0060\u0060\u0060js\\nnormalAnswer();\\n\u0060\u0060\u0060'},
        {type:'text',text:'\u0060\u0060\u0060js workflow\\nexampleOnly();\\n\u0060\u0060\u0060'}
      ]});
    `
    await promisify(execFile)(installation.node, ['--input-type=module', '-e', code, installation.sdk, prefs.activeSession], { env: f.env })
    const before = await readFile(prefs.activeSession, 'utf8')
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: f.env })
    const page = await app.firstWindow()
    const toggle = page.getByRole('button', { name: 'Workflow script', exact: true })
    const script = page.locator('.execution-script')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(script.locator('.code-block')).toHaveCount(0)
    await expect(page.locator('.code-block')).toHaveCount(2)
    await expect(page.locator('.code-block').filter({ hasText: 'normalAnswer();' })).toBeAttached()
    await expect(page.locator('.code-block').filter({ hasText: 'exampleOnly();' })).toBeAttached()
    await toggle.click()
    await expect(script.locator('pre')).toContainText('fixture-check')
    await page.getByRole('button', { name: 'Load earlier history', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Return to latest' })).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await page.getByRole('button', { name: 'Collapse all details' }).click()
    await expect(script.locator('.code-block')).toHaveCount(0)
    await page.keyboard.press('Meta+f')
    await page.getByRole('textbox', { name: 'Find in conversation' }).fill('fixture-check')
    await expect(script.locator('pre')).toContainText('fixture-check')
    await page.getByRole('button', { name: 'Close search' }).click()
    await expect(script.locator('.code-block')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/execution-script-folded.png' })
    await page.reload()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(await readFile(prefs.activeSession, 'utf8')).toBe(before)
    expect(f.requests).toHaveLength(1) // Display-only: no script execution or model request.
  } finally {
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
      await app.close().catch(() => {})
    }
    await f.dispose()
  }
})
