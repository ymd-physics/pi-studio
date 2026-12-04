import { test, expect, _electron as electron } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('scaled hover details answer confirm, cancel and permission options without restoring Studio', async () => {
  const fixture = await createFixture(); let app
  try {
    await writeFile(join(fixture.agentDir, 'extensions/bubble-permission.ts'), `export default function(pi) {
      pi.registerCommand('bubble-permission', {handler: async (_,ctx) => {
        const answer = await ctx.ui.confirm('Allow fixture operation?', 'echo fixture-only');
        ctx.ui.notify('Permission result: ' + answer, 'info');
      }});
      pi.registerCommand('bubble-choice', {handler: async (_,ctx) => {
        const answer = await ctx.ui.select('Choose permission', ['Allow once', 'Always allow', 'Deny']);
        ctx.ui.notify('Permission choice: ' + answer, 'info');
      }});
      pi.registerCommand('bubble-input', {handler: async (_,ctx) => { await ctx.ui.input('Fixture text input', 'Enter text'); }});
    }`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow(), input = page.getByRole('textbox', { name: 'Message Pi' })
    await expect(input).toBeVisible()
    await page.evaluate(() => window.desktop.preferences({ bubbleSize: 'medium' }))
    await page.reload(); await expect(input).toBeVisible(); await input.fill('preserve permission draft')
    const handle = await page.evaluate(async () => {
      window.__bubbleNotices = []
      window.desktop.onEvent(e => { if (e.type === 'extension_ui_request' && e.method === 'notify') window.__bubbleNotices.push(e.message) })
      return (await window.desktop.snapshot()).handle
    })
    const opened = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Switch to desktop bubble' }).click()
    const bubble = await opened
    await expect(bubble.locator('.activity-rail')).toBeVisible()
    const hidden = async () => {
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('bubble.html')).isVisible())).toBe(false)
    }
    await hidden()
    for (const [command, button, result] of [
      ['/bubble-permission', 'Confirm', 'Permission result: true'],
      ['/bubble-permission', 'Cancel', 'Permission result: false'],
      ['/bubble-choice', 'Allow once', 'Permission choice: Allow once'],
    ]) {
      await page.evaluate(({ command, handle }) => { void window.desktop.command('prompt', { message: command }, handle) }, { command, handle })
      await expect(bubble.locator('[data-kind=waiting] .state-count')).toHaveText('1')
      await bubble.locator('[data-kind=waiting]').hover()
      const panel = bubble.locator('.activity-panel')
      await expect(panel).toBeVisible()
      if (command === '/bubble-permission') await expect(panel).toContainText('echo fixture-only')
      await panel.getByRole('button', { name: button, exact: true }).click()
      await expect.poll(() => page.evaluate(() => window.__bubbleNotices.at(-1))).toBe(result)
      await expect(bubble.locator('[data-kind=waiting]')).toHaveCount(0)
      await hidden()
    }
    await page.evaluate(handle => { void window.desktop.command('prompt', { message: '/bubble-input' }, handle) }, handle)
    await expect(bubble.locator('[data-kind=waiting]')).toBeVisible()
    await bubble.locator('[data-kind=waiting]').hover()
    await bubble.getByRole('button', { name: 'Review in Studio' }).click()
    await expect(input).toHaveValue('preserve permission draft')
    await expect(page.getByRole('dialog', { name: 'Fixture text input' })).toBeVisible()
  } finally {
    if (app) { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {}) }
    await fixture.dispose()
  }
})
