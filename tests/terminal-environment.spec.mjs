import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('native terminal environment labels follow shell activation, themes, resizing and renderer reload', async () => {
  const fixture = await createFixture(), requestsBefore = fixture.requests.length
  let app
  try {
    const venv = join(fixture.root, 'analysis env')
    execFileSync('/usr/bin/python3', ['-m', 'venv', '--without-pip', venv])
    await writeFile(join(fixture.root, '.zshrc'), `PROMPT='fixture> '\nHISTFILE=$HOME/history\nSAVEHIST=0\nexport CONDA_PREFIX=/fixture/base CONDA_DEFAULT_ENV=base CONDA_SHLVL=1\n`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE,
      env: { ...fixture.env, HOME: fixture.root, ZDOTDIR: fixture.root, SHELL: '/bin/zsh' }, timeout: 20000 })
    const page = await app.firstWindow(), errors = []
    page.on('pageerror', error => errors.push(String(error)))
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const info = await page.evaluate(workspace => window.desktop.createTerminal(workspace), fixture.workspace)
    await page.locator(`[data-terminal-id="${info.id}"]`).click()
    const view = page.locator('.terminal-view:not([hidden])')
    await expect.poll(() => page.evaluate(async id => (await window.desktop.terminals()).find(item => item.id === id)?.state, info.id)).toBe('ready')
    const command = async text => { await view.locator('.xterm-helper-textarea').focus(); await page.keyboard.insertText(text); await page.keyboard.press('Enter') }
    await expect(view.getByTitle('conda: base')).toBeVisible()
    await command(`source '${venv}/bin/activate'`)
    await expect(view.getByTitle('venv: analysis env')).toBeVisible()
    await expect(view.getByTitle('conda: base')).toBeVisible()
    const longName = '研究-' + 'long-environment-'.repeat(12)
    await command(`export CONDA_DEFAULT_ENV='${longName}'; export VIRTUAL_ENV_PROMPT='(uv project) '`)
    await expect(view.getByTitle('venv: uv project')).toBeVisible()
    await expect(view.locator('.terminal-view__environment').first()).toContainText('conda: 研究-')
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
      for (const width of [1280, 760]) {
        await page.setViewportSize({ width, height: 820 })
        const fits = await view.locator('.terminal-view__native-environments').evaluate(context => {
          const bounds = context.getBoundingClientRect()
          return [...context.children].every(child => { const rect = child.getBoundingClientRect(); return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 })
        })
        expect(fits).toBe(true)
        await view.screenshot({ path: `test-results/terminal-environment-${dark ? 'dark' : 'light'}-${width}.png` })
      }
    }
    await page.reload()
    await page.locator(`[data-terminal-id="${info.id}"]`).click()
    await expect(view.locator('.terminal-view__shelf')).toHaveCount(0)
    // Shell metadata survives renderer reload; already-acknowledged PTY bytes
    // are not a terminal screen snapshot. Verify the live badges, then new output.
    await expect(view.getByTitle('venv: uv project')).toBeVisible()
    await command('deactivate; unset VIRTUAL_ENV_PROMPT CONDA_PREFIX CONDA_DEFAULT_ENV CONDA_SHLVL')
    await expect.poll(() => page.evaluate(async id => (await window.desktop.terminals()).find(item => item.id === id)?.environment, info.id)).toEqual({})
    await expect(view.locator('.terminal-view__environment')).toHaveCount(0)
    await expect(view.locator('.xterm-rows')).toContainText('fixture>')
    expect(errors).toEqual([])
    expect(fixture.requests).toHaveLength(requestsBefore)
  } finally {
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {})
      await app.close().catch(() => {})
    }
    await fixture.dispose()
  }
})
