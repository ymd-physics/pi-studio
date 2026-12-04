import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('collapsed workspaces summarize real hidden sessions, retain tools and use integrated terminal icons', async () => {
  const fixture = await createFixture()
  let app
  const requestsBefore = fixture.requests.length
  const name = 'Research workspace with a deliberately long name'
  try {
    const preferencesPath = join(fixture.dataDir, 'preferences.json')
    const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'))
    preferences.workspaces[0].name = name
    preferences.workspaces[0].pinned = true
    await writeFile(preferencesPath, JSON.stringify(preferences))
    await writeFile(join(fixture.agentDir, 'extensions/status.ts'), `import { access } from 'node:fs/promises'
export default function(pi) {
  pi.registerCommand('status-hold', { handler: async (_, ctx) => {
    while (true) { try { await access(ctx.cwd + '/release-status'); return } catch {} await new Promise(r => setTimeout(r, 50)) }
  } })
  pi.registerCommand('status-ask', { handler: async (_, ctx) => {
    await Promise.all([ctx.ui.confirm('First permission?', 'Fixture only'), ctx.ui.confirm('Second permission?', 'Fixture only')])
  } })
}`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE,
      env: { ...fixture.env, HOME: fixture.root, ZDOTDIR: fixture.root, SHELL: '/bin/zsh' } })
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', e => errors.push(String(e)))
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const hidden = await page.evaluate(async workspace => {
      window.__statusRequests = []
      window.desktop.onEvent(event => { if (event.type === 'extension_ui_request' && event.method === 'confirm') window.__statusRequests.push(event) })
      const busy = await window.desktop.open(workspace)
      const waiting = await window.desktop.open(workspace)
      void window.desktop.command('prompt', { message: '/status-hold' }, busy.handle)
      void window.desktop.command('prompt', { message: '/status-ask' }, waiting.handle)
      const terminals = [await window.desktop.createTerminal(workspace), await window.desktop.createTerminal(workspace)]
      return { busy: busy.handle, waiting: waiting.handle, terminals }
    }, fixture.workspace)
    await expect.poll(() => page.evaluate(() => window.desktop.runningSessions().then(s => s.map(x => x.pendingRequests)))).toEqual([0, 0, 2])
    expect(await page.locator(`.session-view[data-session-handle="${hidden.waiting}"]`).count()).toBe(0)
    await expect.poll(() => page.evaluate(() => window.desktop.terminals().then(s => s.every(t => t.state === 'ready')))).toBe(true)
    await page.evaluate(id => window.desktop.terminal.write(id, 'while [[ ! -f release-terminal ]]; do sleep 0.1; done\r'), hidden.terminals[0].id)
    const terminalRow = page.locator(`[data-terminal-id="${hidden.terminals[0].id}"]`)
    await expect(terminalRow.locator('.terminal-status-icon')).toHaveAttribute('data-state', 'running')
    await expect(terminalRow.locator('.terminal-progress-corner')).toHaveCount(1)
    await expect(page.locator('.terminal-live-dot')).toHaveCount(0)
    // Compare the actual terminal badge in selected and hovered rows, not a mock.
    await page.locator('.app').evaluate(el => el.style.gridTemplateColumns = '300px minmax(0, 1fr)')
    await terminalRow.click()
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
      await terminalRow.hover()
      const backdrop = await terminalRow.evaluate(el => ({ row: getComputedStyle(el).backgroundColor, badge: getComputedStyle(el.querySelector('.terminal-progress-corner')).backgroundColor }))
      expect(backdrop.row).toBe(backdrop.badge)
      await expect(terminalRow.locator('.terminal-window-icon')).toHaveAttribute('stroke-width', '1.6')
      await expect(terminalRow.locator('.terminal-progress-corner svg')).toHaveCSS('animation-name', 'none')
      await page.locator('.sidebar').screenshot({ path: `test-results/workspace-status-expanded-${dark ? 'dark' : 'light'}.png` })
    }
    const fold = page.getByRole('button', { name, exact: true })
    await fold.click()
    const summary = fold.locator('.workspace-status-summary')
    const counts = () => summary.locator('.workspace-stat').evaluateAll(nodes => Object.fromEntries(nodes.map(n => [n.dataset.status, Number(n.dataset.count)])))
    await expect.poll(counts).toEqual({ active: 1, working: 1, waiting: 1, terminal: 1, terminalRunning: 1 })
    await expect(summary.locator('.terminal-progress-corner')).toHaveCount(1)
    const more = page.getByRole('button', { name: `Workspace actions for ${name}`, exact: true })
    for (const theme of ['light', 'pine', 'dark', 'ocean']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; document.documentElement.classList.toggle('dark', ['dark', 'ocean'].includes(theme)) }, theme)
      for (const width of [190, 220, 250, 300, 360]) {
        await page.setViewportSize({ width: width < 250 ? 760 : 1280, height: 820 })
        await page.evaluate(width => {
          localStorage.setItem('pi.desktop.sidebarWidth', String(width))
        }, width)
        // The separator updates React state, unlike a CSS-only simulated rail.
        const separator = page.getByRole('separator', { name: 'Resize workspace sidebar' })
        await separator.focus()
        await separator.press('Home')
        const min = Number(await separator.getAttribute('aria-valuemin'))
        for (let value = min; value < width; value += 20) await separator.press('ArrowRight')
        // Use CSS geometry for the remaining non-20px increment only.
        await page.locator('.app').evaluate((el, width) => el.style.gridTemplateColumns = `${width}px minmax(0, 1fr)`, width)
        const geometry = await fold.evaluate(el => {
          const name = el.querySelector('.workspace-name').getBoundingClientRect(), stats = el.querySelector('.workspace-status-summary').getBoundingClientRect()
          const heading = el.closest('.workspace-heading'), bounds = heading.getBoundingClientRect(), btn = el.getBoundingClientRect()
          const tools = [...heading.querySelectorAll('.icon-button')].filter(x => getComputedStyle(x).display !== 'none').map(x => x.getBoundingClientRect())
          return { fits: heading.scrollWidth <= heading.clientWidth + 1 && stats.right <= btn.right + 1 && tools.every(x => x.right <= bounds.right + 1 && x.left >= btn.right - 1),
            nameWidth: name.width, statsWidth: stats.width, buttonWidth: btn.width, headingWidth: bounds.width, statsChildren: [...el.querySelectorAll('.workspace-stat')].map(n=>[n.dataset.status,n.getBoundingClientRect().width]), overlap: name.right > stats.left + .5 && name.bottom > stats.top + .5, separateLine: stats.top >= name.bottom - .5, sameLine: Math.abs((name.top + name.height / 2) - (stats.top + stats.height / 2)) < 1 }
        })
        expect(geometry, `${theme} ${width}`).toMatchObject({ fits: true, overlap: false })
        expect(geometry.sameLine || geometry.separateLine).toBe(true)
        expect(geometry.nameWidth, `${theme} ${width} name ${JSON.stringify(geometry)}`).toBeGreaterThan(4)
        if (width <= 300) await expect(more).toBeVisible()
        else await expect(page.getByRole('button', { name: `Search sessions in ${name}`, exact: true })).toBeVisible()
        await page.locator('.sidebar').screenshot({ path: `test-results/workspace-status-${theme}-${width}.png` })
      }
    }
    await page.setViewportSize({ width: 760, height: 820 })
    await page.locator('.app').evaluate(el => el.style.gridTemplateColumns = '220px minmax(0, 1fr)')
    await more.click()
    await expect(page.getByRole('menuitem', { name: 'Search sessions', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Workspace information', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()
    // Snapshot refreshes are serialized behind a pending slash command; route
    // the request's native event id directly, like the actual dialog response.
    const answer = async () => page.evaluate(async handle => {
      const request = window.__statusRequests.shift()
      if (request.desktopSession !== handle) throw new Error('Wrong request owner')
      await window.desktop.respond({ type: 'extension_ui_response', desktopSession: handle, id: request.id, confirmed: true })
    }, hidden.waiting)
    await answer()
    await expect.poll(() => page.evaluate(handle => window.desktop.runningSessions().then(s => s.find(x => x.handle === handle)?.pendingRequests), hidden.waiting)).toBe(1)
    await expect.poll(counts).toEqual({ active: 1, working: 1, waiting: 1, terminal: 1, terminalRunning: 1 })
    await answer()
    await expect.poll(counts).toEqual({ active: 2, working: 1, terminal: 1, terminalRunning: 1 })
    await writeFile(join(fixture.workspace, 'release-status'), '')
    await writeFile(join(fixture.workspace, 'release-terminal'), '')
    await expect.poll(counts).toEqual({ active: 3, terminal: 2 })
    await fold.click()
    await expect(summary).toHaveCount(0)
    await expect(terminalRow.locator('.terminal-progress-corner')).toHaveCount(0)
    const dotDiameter = await page.locator('.session-status.is-active svg').first().evaluate(svg => Number(svg.getAttribute('width')) * Number(svg.querySelector('circle').getAttribute('r')) * 2 / 24)
    expect(dotDiameter).toBeCloseTo(9)
    expect(errors).toEqual([])
    expect(fixture.requests).toHaveLength(requestsBefore)
  } finally {
    await writeFile(join(fixture.workspace, 'release-status'), '').catch(() => {})
    await writeFile(join(fixture.workspace, 'release-terminal'), '').catch(() => {})
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
      await app.close().catch(() => {})
    }
    await fixture.dispose()
  }
})
