import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const launch = env => electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env, timeout: 20000 })
async function stop(app) {
  if (!app) return
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {})
  await app.close().catch(() => {})
}
test('native-only terminal: line editing, completion, workspace UI, fonts and lifecycle', async () => {
  const fixture = await createFixture()
  const env = { ...fixture.env, HOME: fixture.root, ZDOTDIR: fixture.root, SHELL: '/bin/zsh', TERMINAL_EXPECTED: 'inherited-fixture' }
  await writeFile(join(fixture.root, '.zshrc'), `PROMPT='fixture> '\nHISTFILE=$HOME/history\nautoload -Uz compinit; compinit -i -D\n_proofargs() { compadd alpha alpine beta; }\nproofcmd() { print -r -- "$*" > terminal-completion; }\ncompdef _proofargs proofcmd\n`)
  let app
  const errors = [], requestsBefore = fixture.requests.length
  try {
    app = await launch(env)
    const page = await app.firstWindow()
    page.on('pageerror', error => errors.push(String(error)))
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const ai = await page.evaluate(() => window.desktop.snapshot())
    await page.evaluate(() => {
      window.__terminalPrompts = {}
      window.desktop.onEvent(record => { if (record.type === 'desktop_terminal_sessions') for (const info of record.terminals) if (info.state === 'ready') window.__terminalPrompts[info.id] = (window.__terminalPrompts[info.id] || 0) + 1 })
    })
    await page.getByRole('button', { name: 'New session in Research' }).click()
    await page.getByRole('menuitem', { name: 'New terminal', exact: true }).click()
    const view = page.locator('.terminal-view:not([hidden])')
    await expect(view).toBeVisible()
    const id = await page.locator('.terminal-link.selected').getAttribute('data-terminal-id')
    const row = page.locator(`[data-terminal-id="${id}"]`)
    const ready = () => expect.poll(() => page.evaluate(async id => (await window.desktop.terminals()).find(item => item.id === id)?.state, id)).toBe('ready')
    const input = view.locator('.xterm-helper-textarea')
    const send = async text => { await input.focus(); await page.keyboard.insertText(text); await page.keyboard.press('Enter') }
    const command = async text => {
      const previous = await page.evaluate(id => window.__terminalPrompts[id] || 0, id)
      await send(text)
      await expect.poll(() => page.evaluate(id => window.__terminalPrompts[id] || 0, id)).toBeGreaterThan(previous)
      await ready()
    }
    await ready()
    await expect(view.locator('.terminal-view__shelf')).toHaveCount(0)
    await expect(view.getByRole('textbox', { name: 'Terminal command' })).toHaveCount(0)
    const status = row.locator('.terminal-status-icon'), busy = status.locator('.terminal-progress-corner')
    await expect(status).toHaveAttribute('data-state', 'ready')
    await expect(busy).toHaveCount(0)
    await send('while [[ ! -f terminal-release ]]; do sleep 0.1; done')
    await expect(status).toHaveAttribute('data-state', 'running')
    await expect(busy).toHaveCSS('color', 'rgb(170, 104, 10)')
    await expect(busy.locator('svg')).toHaveCSS('animation-name', 'none')
    await writeFile(join(fixture.workspace, 'terminal-release'), '')
    await ready()
    await expect(busy).toHaveCount(0)
    await input.focus(); await page.keyboard.type('proofcmd bet'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter')
    await expect.poll(() => readFile(join(fixture.workspace, 'terminal-completion'), 'utf8').catch(() => '')).toBe('beta\n')
    await ready()
    await input.focus(); await page.keyboard.type('cancel this draft'); await page.keyboard.press('Control+c')
    await command("printf '%s' \"$TERMINAL_EXPECTED\" > terminal-env")
    expect(await readFile(join(fixture.workspace, 'terminal-env'), 'utf8')).toBe('inherited-fixture')
    await expect(view.locator('.xterm-rows')).toContainText('Completed ·')
    for (const [seconds, duration] of [[61, '1 m 01 s'], [3661, '1 h 01 m 01 s'], [90061, '1 d 01 h 01 m 01 s']]) {
      await command(`_terminal_proof_started=$(( EPOCHREALTIME - ${seconds} ))`)
      await expect(view.locator('.xterm-rows')).toContainText(`Completed · ${duration}`)
    }
    await expect(view.getByRole('group', { name: 'Terminal font size' }).getByRole('button')).toHaveCount(2)
    await page.getByRole('button', { name: 'Workspace information for Research' }).click()
    const workspaceDialog = page.getByRole('dialog', { name: 'Workspace information' })
    await workspaceDialog.getByRole('button', { name: 'Rename workspace…' }).click()
    await workspaceDialog.getByLabel('Display name').fill('Quantum lab')
    await workspaceDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(workspaceDialog.locator('.pp-heading')).toContainText('Quantum lab')
    await workspaceDialog.getByRole('button', { name: 'Close workspace information' }).click()
    await expect(view.locator('.breadcrumbs')).toContainText('Quantum lab')
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
      for (const width of [1280, 760]) {
        await page.setViewportSize({ width, height: 820 })
        await expect(view.locator('.xterm')).toHaveCSS('font-size', width <= 760 ? '14px' : '15px')
        const fits = await view.evaluate(element => {
          const output = element.querySelector('.terminal-view__output').getBoundingClientRect(), bounds = element.getBoundingClientRect()
          return output.right <= bounds.right && output.left > bounds.left && output.bottom <= bounds.bottom
        })
        expect(fits).toBe(true)
        await view.screenshot({ path: `test-results/terminal-${dark ? 'dark' : 'light'}-${width}.png` })
      }
    }
    await page.setViewportSize({ width: 1280, height: 820 })
    await view.getByRole('button', { name: 'Increase terminal font size' }).click()
    await expect.poll(() => page.evaluate(async () => (await window.desktop.boot()).preferences.terminalFontSize)).toBe(16)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.2))
    await expect(view.locator('.xterm')).toHaveCSS('font-size', '16px')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))
    await row.click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Rename…' }).click()
    await page.getByRole('textbox', { name: 'Terminal name' }).fill('Experiment')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(row).toContainText('Experiment')
    await input.focus(); await page.keyboard.type('printf kept > native-draft')
    await row.click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Clear output' }).click()
    await expect(readFile(join(fixture.workspace, 'native-draft'), 'utf8')).rejects.toThrow()
    await input.focus(); await page.keyboard.press('Enter')
    await expect.poll(() => readFile(join(fixture.workspace, 'native-draft'), 'utf8').catch(() => '')).toBe('kept')
    await ready()
    await send("printf '%s ' $$ > terminal-owned.pid; /bin/sh -c 'printf %s $$ >> terminal-owned.pid; exec sleep 60'")
    await expect.poll(() => readFile(join(fixture.workspace, 'terminal-owned.pid'), 'utf8').catch(() => '')).toMatch(/^\d+ \d+$/)
    const pids = (await readFile(join(fixture.workspace, 'terminal-owned.pid'), 'utf8')).split(' ').map(Number)
    expect(pids.every(alive)).toBe(true)
    await expect(status).toHaveAttribute('data-state', 'running')
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
      await expect(busy).toHaveCSS('color', dark ? 'rgb(233, 179, 95)' : 'rgb(170, 104, 10)')
    }
    await page.locator('.session-link:not(.terminal-link)').filter({ hasText: 'Discuss the harmonic oscillator' }).click()
    expect(pids.every(alive)).toBe(true)
    await row.click(); await input.focus(); await page.keyboard.press('Control+c')
    await ready(); await expect(busy).toHaveCount(0)
    await expect.poll(() => alive(pids[1])).toBe(false)
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async (_window, options) => { globalThis.terminalCloseOptions = options; return { response: 0 } } })
    await view.getByRole('button', { name: 'Close terminal', exact: true }).click()
    await expect.poll(() => app.evaluate(() => globalThis.terminalCloseOptions?.message)).toBe('Close this terminal?\n\n“Experiment”')
    expect(await app.evaluate(() => globalThis.terminalCloseOptions)).toMatchObject({ defaultId: 0, cancelId: 0 })
    await expect(row).toBeVisible(); expect(alive(pids[0])).toBe(true)
    await page.evaluate(() => window.desktop.preferences({ language: 'zh-CN' }))
    expect(await page.evaluate(id => window.desktop.closeTerminal(id), id)).toBe(false)
    expect((await app.evaluate(() => globalThis.terminalCloseOptions)).message).toBe('关闭这个终端吗？\n\n“Experiment”')
    await page.evaluate(() => window.desktop.preferences({ language: 'en' }))
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }) })
    await view.getByRole('button', { name: 'Close terminal', exact: true }).click()
    await expect(page.locator('.terminal-link')).toHaveCount(0)
    await expect.poll(() => pids.some(alive)).toBe(false)
    expect(fixture.requests).toHaveLength(requestsBefore)
    expect(await readFile(ai.state.sessionFile, 'utf8')).not.toContain('terminal-env')
    expect(errors).toEqual([])
  } finally { await stop(app); await fixture.dispose() }
})

test('confirmed quit ends every temporary terminal and restores only AI history and shared preferences', async () => {
  const fixture = await createFixture()
  const env = { ...fixture.env, HOME: fixture.root, ZDOTDIR: fixture.root, SHELL: '/bin/zsh' }
  await writeFile(join(fixture.root, '.zshrc'), 'PROMPT="fixture> "\nHISTFILE=$HOME/history\nSAVEHIST=0\n')
  await writeFile(join(fixture.root, 'history'), 'keep-existing-history\n')
  let app
  try {
    app = await launch(env)
    let page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const ai = await page.evaluate(() => window.desktop.snapshot()), original = await readFile(ai.state.sessionFile, 'utf8')
    await page.evaluate(() => window.desktop.preferences({ terminalFontSize: 18 }))
    await page.evaluate(workspace => window.desktop.renameWorkspace(workspace, 'Persistent workspace name'), fixture.workspace)
    const pids = []
    for (let i = 0; i < 2; i++) {
      const info = await page.evaluate(workspace => window.desktop.createTerminal(workspace), fixture.workspace)
      await expect.poll(() => page.evaluate(async id => (await window.desktop.terminals()).find(item => item.id === id)?.state, info.id)).toBe('ready')
      await page.evaluate(({ id, i }) => window.desktop.terminal.write(id, `printf '%s ' $$ > quit-${i}.pid; /bin/sh -c 'printf %s $$ >> quit-${i}.pid; exec sleep 60'\r`), { id: info.id, i })
      await expect.poll(() => readFile(join(fixture.workspace, `quit-${i}.pid`), 'utf8').catch(() => '')).toMatch(/^\d+ \d+$/)
      pids.push(...(await readFile(join(fixture.workspace, `quit-${i}.pid`), 'utf8')).split(' ').map(Number))
    }
    expect(pids.every(alive)).toBe(true)
    const closed = app.waitForEvent('close')
    await app.evaluate(({ app, dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); app.quit() })
    await closed; app = undefined
    await expect.poll(() => pids.some(alive)).toBe(false)
    expect(await readFile(join(fixture.root, 'history'), 'utf8')).toBe('keep-existing-history\n')
    app = await launch(env); page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    expect(await page.evaluate(() => window.desktop.terminals())).toEqual([])
    const restored = (await page.evaluate(() => window.desktop.boot())).preferences
    expect(restored.terminalFontSize).toBe(18)
    expect(restored.workspaces[0]).toMatchObject({ name: 'Persistent workspace name', path: fixture.workspace })
    expect(await readFile(ai.state.sessionFile, 'utf8')).toBe(original)
  } finally { await stop(app); await fixture.dispose() }
})
