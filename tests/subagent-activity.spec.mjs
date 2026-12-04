import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('native child status reaches hidden sidebar, exclusive workspace summary and bubble without making the parent busy', async () => {
  const fixture = await createFixture()
  const requestsBefore = fixture.requests.length
  const workspaceName = 'Research workspace with a deliberately long name'
  let app
  try {
    const preferencesPath = join(fixture.dataDir, 'preferences.json')
    const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'))
    preferences.workspaces[0].name = workspaceName
    preferences.workspaces[0].pinned = true
    await writeFile(preferencesPath, JSON.stringify(preferences))
    // Simulate the public status widget through real native RPC. No children,
    // real providers, user configuration, or installed plugin are started/changed.
    await writeFile(join(fixture.agentDir, 'extensions/child-display.ts'), `import { access } from 'node:fs/promises'
export default function(pi) {
  pi.registerCommand('children-fixture', { handler: async (args, ctx) => {
    const input = JSON.parse(args)
    ctx.ui.setWidget('__pi_desktop_subagents_v1__', [JSON.stringify({ availability: 'available', updatedAt: Date.now(), error: input.error, agents: input.states.map((state, i) => ({ id: String(i), name: 'Worker ' + i, state })) })])
  } })
  pi.registerCommand('activity-hold', { handler: async (_, ctx) => {
    while (true) { try { await access(ctx.cwd + '/release-activity'); return } catch {} await new Promise(r => setTimeout(r, 50)) }
  } })
  pi.registerCommand('activity-ask', { handler: async (_, ctx) => {
    await Promise.all([ctx.ui.confirm('First permission?', 'Fixture only'), ctx.ui.confirm('Second permission?', 'Fixture only')])
  } })
}`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE,
      env: { ...fixture.env, HOME: fixture.root, ZDOTDIR: fixture.root, SHELL: '/bin/zsh' }, timeout: 20000 })
    const page = await app.firstWindow(), errors = []
    page.on('pageerror', error => errors.push(String(error)))
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const sessions = await page.evaluate(async workspace => {
      window.__activityRequests = []
      window.desktop.onEvent(event => { if (event.type === 'extension_ui_request' && event.method === 'confirm') window.__activityRequests.push(event) })
      const child = await window.desktop.open(workspace)
      await window.desktop.command('set_session_name', { name: 'Child parent' }, child.handle)
      const busy = await window.desktop.open(workspace)
      await window.desktop.command('set_session_name', { name: 'Busy parent' }, busy.handle)
      const waiting = await window.desktop.open(workspace)
      await window.desktop.command('set_session_name', { name: 'Permission parent' }, waiting.handle)
      void window.desktop.command('prompt', { message: '/activity-hold' }, busy.handle)
      void window.desktop.command('prompt', { message: '/activity-ask' }, waiting.handle)
      const terminal = await window.desktop.createTerminal(workspace)
      await window.desktop.createTerminal(workspace)
      return { child: child.handle, busy: busy.handle, waiting: waiting.handle, terminal: terminal.id }
    }, fixture.workspace)
    await expect.poll(() => page.evaluate(() => window.desktop.terminals().then(ts => ts.every(t => t.state === 'ready')))).toBe(true)
    await page.evaluate(id => window.desktop.terminal.write(id, 'while [[ ! -f release-activity ]]; do sleep 0.1; done\r'), sessions.terminal)
    await expect.poll(() => page.evaluate(id => window.desktop.terminals().then(ts => ts.find(t => t.id === id)?.state), sessions.terminal)).toBe('running')
    const update = async (states, error) => page.evaluate(({ handle, states, error }) => window.desktop.command('prompt', { message: '/children-fixture ' + JSON.stringify({ states, error }) }, handle), { handle: sessions.child, states, error })
    const raw = () => page.evaluate(async handle => (await window.desktop.runningSessions()).find(s => s.handle === handle), sessions.child)
    const row = page.locator('.session-link').filter({ hasText: 'Child parent' })
    await update(['running', 'queued', 'waiting', 'complete', 'failed'])
    await expect.poll(raw).toMatchObject({ status: 'active', subagentActivity: { count: 3, stale: false } })
    await expect(row).toHaveAttribute('data-status', 'subagents')
    await expect(row.locator('.subagent-activity-icon')).toHaveAttribute('width', '16')
    await expect(row.locator('.subagent-activity-icon circle')).toHaveCount(3)
    await expect(row.locator('.subagent-activity-orbit')).toHaveCSS('animation-name', 'subagent-orbit')
    const firstTransform = await row.locator('.subagent-activity-orbit').evaluate(el => getComputedStyle(el).transform)
    await expect.poll(() => row.locator('.subagent-activity-orbit').evaluate(el => getComputedStyle(el).transform)).not.toBe(firstTransform)
    expect(await page.locator(`.session-view[data-session-handle="${sessions.child}"]`).count()).toBe(0)
    expect((await page.evaluate(handle => window.desktop.snapshot(handle), sessions.child)).state.isStreaming).toBe(false)
    for (const states of [['queued'], ['waiting']]) {
      await update(states)
      await expect(row).toHaveAttribute('data-status', 'subagents')
    }
    await update(['running', 'queued', 'waiting'])
    const fold = page.getByRole('button', { name: workspaceName, exact: true })
    await fold.click()
    const summary = fold.locator('.workspace-status-summary')
    const counts = () => summary.locator('.workspace-stat').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.dataset.status, Number(node.dataset.count)])))
    await expect.poll(counts).toEqual({ active: 1, working: 1, subagents: 1, waiting: 1, terminal: 1, terminalRunning: 1 })
    for (const theme of ['light', 'pine', 'dark', 'ocean']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; document.documentElement.classList.toggle('dark', ['dark', 'ocean'].includes(theme)) }, theme)
      for (const width of [190, 220, 250, 300, 360]) {
        await page.locator('.app').evaluate((el, width) => { el.style.gridTemplateColumns = width + 'px minmax(0,1fr)' }, width)
        const geometry = await fold.evaluate(button => {
          const heading = button.closest('.workspace-heading'), stats = button.querySelector('.workspace-status-summary').getBoundingClientRect(), name = button.querySelector('.workspace-name').getBoundingClientRect(), bounds = button.getBoundingClientRect()
          return { fits: heading.scrollWidth <= heading.clientWidth + 1 && stats.right <= bounds.right + 1, nameWidth: name.width, noOverlap: name.right <= stats.left + 1 || name.bottom <= stats.top + 1, widths: { heading: heading.clientWidth, scroll: heading.scrollWidth, stats: stats.width, button: bounds.width, statsRight: stats.right, buttonRight: bounds.right } }
        })
        expect(geometry, theme + '/' + width + ' ' + JSON.stringify(geometry)).toMatchObject({ fits: true, noOverlap: true })
        expect(geometry.nameWidth, theme + '/' + width).toBeGreaterThan(4)
      }
      await page.locator('.sidebar').screenshot({ path: `test-results/subagent-activity-${theme}.png` })
    }
    await update(['running', 'waiting'], 'Fixture status offline')
    await expect(summary.locator('.subagent-activity-icon')).toHaveAttribute('data-stale', 'true')
    await expect(summary.locator('.subagent-activity-orbit')).toHaveCSS('animation-play-state', 'paused')
    await update(['queued'])
    await expect(summary.locator('.subagent-activity-orbit')).toHaveCSS('animation-play-state', 'running')
    // The ordinary parent can accept a new real model turn while its child is active.
    await page.evaluate(handle => window.desktop.command('prompt', { message: 'Continue the parent independently' }, handle), sessions.child)
    await expect.poll(raw).toMatchObject({ status: 'active', subagentActivity: { count: 1, stale: false } })
    expect(fixture.requests.length).toBeGreaterThan(requestsBefore)
    // Actual parent permission remains above child activity and counts once.
    await page.evaluate(handle => { void window.desktop.command('prompt', { message: '/activity-ask' }, handle) }, sessions.child)
    await expect.poll(counts).toEqual({ working: 1, waiting: 2, active: 1, terminal: 1, terminalRunning: 1 })
    const answer = async handle => page.evaluate(async handle => {
      const index = window.__activityRequests.findIndex(request => request.desktopSession === handle)
      if (index < 0) throw new Error('Missing native request')
      const [request] = window.__activityRequests.splice(index, 1)
      await window.desktop.respond({ type: 'extension_ui_response', desktopSession: handle, id: request.id, confirmed: true })
    }, handle)
    await answer(sessions.child)
    await expect.poll(raw).toMatchObject({ pendingRequests: 1 })
    await answer(sessions.child)
    await expect.poll(counts).toEqual({ active: 1, working: 1, subagents: 1, waiting: 1, terminal: 1, terminalRunning: 1 })
    await page.evaluate(() => window.desktop.enterBubble())
    await expect.poll(async () => (await app.windows()).length).toBe(2)
    const bubble = (await app.windows()).find(window => window !== page)
    await bubble.emulateMedia({ reducedMotion: 'no-preference' })
    const childGroup = bubble.locator('[data-kind=subagents]')
    await expect(childGroup).toHaveCount(1)
    await expect(childGroup.locator('.subagent-activity-icon circle')).toHaveCount(3)
    await childGroup.hover()
    const bubbleRow = bubble.locator(`[data-item-id="${sessions.child}"]`)
    await expect(bubbleRow).toBeVisible()
    await expect(bubble.locator('[data-kind=waiting] .state-count')).toHaveText('1')
    await expect(page.locator('html')).toHaveAttribute('data-activity-paused', 'true')
    await update(['complete', 'failed'])
    await expect(childGroup).toHaveCount(0)
    await update(['queued'], 'offline')
    await expect(childGroup.locator('.subagent-activity-orbit')).toHaveCSS('animation-play-state', 'paused')
    await update(['waiting'])
    await expect(childGroup.locator('.subagent-activity-orbit')).toHaveCSS('animation-play-state', 'running')
    const bubbleTransform = await childGroup.locator('.subagent-activity-orbit').evaluate(el => getComputedStyle(el).transform)
    await expect.poll(() => childGroup.locator('.subagent-activity-orbit').evaluate(el => getComputedStyle(el).transform)).not.toBe(bubbleTransform)
    await bubble.emulateMedia({ reducedMotion: 'reduce' })
    await expect(childGroup.locator('.subagent-activity-orbit')).toHaveCSS('animation-name', 'none')
    await bubble.emulateMedia({ reducedMotion: 'no-preference' })
    // Avoid scroll-to-stability operations on a native panel that can dismiss
    // when another app takes focus. UI assertions above stay strict; this is
    // only an optional artifact capture of the already-visible bounds.
    const bubbleBounds = await childGroup.boundingBox()
    if (bubbleBounds) await bubble.screenshot({ path: 'test-results/subagent-activity-bubble-row.png', clip: bubbleBounds })
    // Restoring destroys this renderer before the native IPC promise resolves.
    await bubble.evaluate(() => { void window.bubble.restore() })
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.activityPaused)).toBe('false')
    await update(['complete', 'failed', 'stopped'])
    await expect.poll(counts).toEqual({ active: 2, working: 1, waiting: 1, terminal: 1, terminalRunning: 1 })
    expect(errors).toEqual([])
  } finally {
    await writeFile(join(fixture.workspace, 'release-activity'), '').catch(() => {})
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {})
      await app.close().catch(() => {})
    }
    await fixture.dispose()
  }
})
