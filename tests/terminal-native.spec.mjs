import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

async function stop(app) {
  if (!app) return
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {})
  await app.close().catch(() => {})
}
const launch = env => electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env, timeout: 20000 })
for (const oldStyle of [undefined, 'shelf', 'native']) {
  test(`native terminal is the only form with ${oldStyle || 'no'} legacy preference`, async () => {
    const fixture = await createFixture()
    const env = { ...fixture.env, HOME: fixture.root, ZDOTDIR: fixture.root, SHELL: '/bin/zsh' }
    let app
    try {
      const preferencesPath = join(fixture.dataDir, 'preferences.json')
      const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'))
      if (oldStyle) preferences.terminalInputStyle = oldStyle
      await writeFile(preferencesPath, JSON.stringify(preferences))
      await writeFile(join(fixture.root, '.zshrc'), `PROMPT='native> '\nHISTFILE=$HOME/history\nSAVEHIST=0\nautoload -Uz compinit; compinit -i -D\n`)
      app = await launch(env)
      let page = await app.firstWindow()
      await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
      const boot = await page.evaluate(() => window.desktop.boot())
      expect(boot.preferences).not.toHaveProperty('terminalInputStyle')
      expect(await page.evaluate(() => Object.keys(window.desktop.terminal))).not.toEqual(expect.arrayContaining(['submit', 'complete', 'setInputStyle']))
      for (const name of ['submit', 'complete', 'setInputStyle', 'interrupt']) expect(await page.evaluate(name => typeof window.desktop.terminal[name], name)).toBe('undefined')
      await page.getByRole('button', { name: 'Preferences', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Preferences', exact: true })
      await expect(dialog.getByRole('navigation').getByRole('button')).toHaveText(['Appearance', 'Plugins', 'About'])
      await expect(dialog.getByText('Separate input bar')).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Close preferences' }).click()
      const { id } = await page.evaluate(workspace => window.desktop.createTerminal(workspace), fixture.workspace)
      await page.locator(`[data-terminal-id="${id}"]`).click()
      let view = page.locator('.terminal-view:not([hidden])')
      await expect.poll(() => page.evaluate(async id => (await window.desktop.terminals()).find(item => item.id === id)?.state, id)).toBe('ready')
      await expect(view.locator('.terminal-view__shelf')).toHaveCount(0)
      await expect(view.getByRole('textbox', { name: 'Terminal command' })).toHaveCount(0)
      await expect(view.locator('.xterm-rows')).toContainText('native>')
      // Renderer reload must not execute or lose a native line held by the shell.
      await view.locator('.xterm-helper-textarea').focus()
      await page.keyboard.type('printf preserved > native-result')
      await page.evaluate(() => window.desktop.preferences({ terminalFontSize: 18 }))
      await expect(readFile(join(fixture.workspace, 'native-result'), 'utf8')).rejects.toThrow()
      await page.reload()
      await page.locator(`[data-terminal-id="${id}"]`).click()
      view = page.locator('.terminal-view:not([hidden])')
      await view.locator('.xterm-helper-textarea').focus(); await page.keyboard.press('Enter')
      await expect.poll(() => readFile(join(fixture.workspace, 'native-result'), 'utf8').catch(() => '')).toBe('preserved')
      expect(JSON.parse(await readFile(preferencesPath, 'utf8'))).not.toHaveProperty('terminalInputStyle')
      if (!oldStyle) {
        await writeFile(join(fixture.workspace, 'native-completion-proof'), 'NATIVE-COMPLETION-OK\n')
        await view.locator('.xterm-helper-textarea').focus()
        await page.keyboard.type('cat native-completion-pr'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter')
        await expect(view.locator('.xterm-rows')).toContainText('NATIVE-COMPLETION-OK')
        await page.evaluate(() => { window.__nativeOutput = ''; window.desktop.terminal.onOutput(packet => { window.__nativeOutput += packet.data }) })
        await view.locator('.xterm-helper-textarea').focus()
        await page.keyboard.type("read -rs 'answer?Secret: '; printf '%s' \"$answer\" > secret-reply")
        await page.evaluate(() => { window.__nativeOutput = '' })
        await page.keyboard.press('Enter')
        await expect.poll(() => page.evaluate(() => window.__nativeOutput)).toContain('Secret: ')
        await page.keyboard.type('private-fixture-input'); await page.keyboard.press('Enter')
        await expect.poll(() => readFile(join(fixture.workspace, 'secret-reply'), 'utf8').catch(() => '')).toBe('private-fixture-input')
        await expect(view.locator('.xterm-rows')).not.toContainText('private-fixture-input')
        await view.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('if true; then'); await page.keyboard.press('Enter')
        await expect.poll(() => page.evaluate(async id => (await window.desktop.terminals()).find(item => item.id === id)?.promptContext, id)).toBe('cont')
        await page.keyboard.press('Control+c')
        await expect.poll(() => page.evaluate(async id => (await window.desktop.terminals()).find(item => item.id === id)?.promptContext, id)).toBe('start')
        for (const dark of [false, true]) {
          await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
          await view.screenshot({ path: `test-results/terminal-native-${dark ? 'dark' : 'light'}.png` })
        }
      }
      await stop(app); app = await launch(env); page = await app.firstWindow()
      await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
      expect(await page.evaluate(() => window.desktop.terminals())).toEqual([])
      expect((await page.evaluate(() => window.desktop.boot())).preferences).not.toHaveProperty('terminalInputStyle')
      const fresh = await page.evaluate(workspace => window.desktop.createTerminal(workspace), fixture.workspace)
      await page.locator(`[data-terminal-id="${fresh.id}"]`).click()
      await expect(page.locator('.terminal-view:not([hidden]) .xterm-rows')).toContainText('native>')
      await expect(page.locator('.terminal-view__shelf')).toHaveCount(0)
    } finally { await stop(app); await fixture.dispose() }
  })
}
