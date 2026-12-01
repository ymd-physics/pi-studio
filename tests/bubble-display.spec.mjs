import { test, expect, _electron as electron } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('bubble counts waiting sessions, keeps names readable and fits every native size without enlarging hover hit areas', async () => {
  const fixture = await createFixture()
  let app
  const requestsBefore = fixture.requests.length
  try {
    await writeFile(join(fixture.agentDir, 'extensions/bubble-display.ts'), `import { access } from 'node:fs/promises'
export default function(pi) {
  pi.registerCommand('bubble-multi', { handler: async (_,ctx) => {
    await Promise.all([ctx.ui.confirm('First operation?', 'Fixture only'),ctx.ui.confirm('Second operation?', 'Fixture only')])
  } })
  pi.registerCommand('bubble-hold', { handler: async (_,ctx) => {
    while (true) { try { await access(ctx.cwd+'/release-bubble'); return } catch {} await new Promise(r=>setTimeout(r,50)) }
  } })
}`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    const workspaceName = 'Research workspace with a deliberately long display name'
    const handles = await page.evaluate(async ({ workspace, workspaceName }) => {
      const ready = await window.desktop.snapshot()
      await window.desktop.renameWorkspace(workspace, workspaceName)
      await window.desktop.command('set_session_name', { name: 'NQS Researcher' }, ready.handle)
      const busy = await window.desktop.open(workspace), waiting = await window.desktop.open(workspace)
      await window.desktop.command('set_session_name', { name: 'Ground-state sweep with a long descriptive title' }, busy.handle)
      await window.desktop.command('set_session_name', { name: 'Review tools' }, waiting.handle)
      void window.desktop.command('prompt', { message: '/bubble-hold' }, busy.handle)
      void window.desktop.command('prompt', { message: '/bubble-multi' }, waiting.handle)
      return { ready: ready.handle, busy: busy.handle, waiting: waiting.handle }
    }, { workspace: fixture.workspace, workspaceName })
    await expect.poll(() => page.evaluate(() => window.desktop.runningSessions().then(s => s.map(x => x.pendingRequests)))).toEqual([0, 0, 2])
    const opened = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Switch to desktop bubble' }).click()
    const bubble = await opened, orb = bubble.locator('.orb'), badge = bubble.locator('.permission-badge')
    const errors = []
    bubble.on('pageerror', error => errors.push(String(error)))
    const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('bubble.html')).getBounds())
    await expect(badge).toHaveText('1')
    await expect(orb).toHaveAttribute('aria-label', 'Session activity · 1 ready session · 1 running session · 1 session waiting for your response')
    await expect(bubble.locator('[title]')).toHaveCount(0)
    await expect(bubble.locator('.orb-summary')).toHaveText('Ready 1 · Running 1 · Waiting 1')
    const beforeHover = await bounds()
    await app.evaluate(({BrowserWindow})=>{const outside=new BrowserWindow({title:'Bubble hover focus check',width:200,height:200});outside.show();outside.focus()})
    await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Bubble hover focus check')?.isFocused())).toBe(true)
    await orb.hover(); await bubble.waitForTimeout(900)
    await expect(bubble.locator('aside')).toHaveCount(0)
    await expect(bubble.locator('.orb-summary')).toBeVisible()
    const tooltip = await bubble.locator('.orb-summary').evaluate(el => { const r=el.getBoundingClientRect(); return { fits:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight, pointerEvents:getComputedStyle(el).pointerEvents, blocks:!!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('.orb') } })
    expect(tooltip).toEqual({fits:true,pointerEvents:'none',blocks:false})
    expect(await bounds()).toEqual(beforeHover)
    expect(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Bubble hover focus check')?.isFocused())).toBe(true)
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Bubble hover focus check')?.destroy())
    await orb.click()
    await expect(orb).not.toHaveAttribute('title')
    await expect(bubble.locator('.orb-summary')).toHaveCount(0)
    const permission = bubble.locator(`[data-session-handle="${handles.waiting}"]`)
    await expect(permission.locator('.session-name')).toHaveText('Review tools')
    await expect(permission.locator('.session-workspace')).toHaveText(workspaceName)
    await expect(permission.locator('.identity')).not.toHaveAttribute('title')
    await expect(permission).toHaveAttribute('data-status', 'waiting')
    const order = () => bubble.locator('.row').evaluateAll(rows => rows.map(row => row.dataset.sessionHandle))
    const initialOrder = await order()
    expect(initialOrder).toEqual([handles.ready, handles.busy, handles.waiting])
    for (const mode of ['Light', 'Dark']) {
      await bubble.getByRole('button', { name: 'Bubble settings', exact: true }).click()
      await bubble.getByRole('button', { name: mode, exact: true }).click()
      for (const [size, pixels] of [['Small', 68], ['Standard', 84], ['Large', 100]]) {
        await bubble.getByRole('button', { name: size, exact: true }).click()
        await expect(orb).toHaveCSS('width', `${pixels}px`)
        await expect(badge).toHaveCSS('animation-name', 'none')
        await expect(badge).toHaveCSS('background-color', mode === 'Light' ? 'rgb(168, 107, 14)' : 'rgb(233, 179, 95)')
        await bubble.getByRole('button', { name: 'Bubble settings', exact: true }).click()
        const geometry = await bubble.evaluate(() => {
          const badge = document.querySelector('.permission-badge').getBoundingClientRect()
          const panel = document.querySelector('aside'), box = panel.getBoundingClientRect()
          const rows = [...document.querySelectorAll('.row')]
          return { badgeFits: badge.left >= 0 && badge.top >= 0 && badge.right <= innerWidth && badge.bottom <= innerHeight,
            width: box.width, maxHeight: getComputedStyle(panel).maxHeight, height: box.height,
            noOverflow: rows.every(row => row.scrollWidth <= row.clientWidth + 1),
            dot: document.querySelector('.dot').getAttribute('width') }
        })
        expect(geometry).toMatchObject({ badgeFits: true, width: 316, maxHeight: '316px', noOverflow: true, dot: '12' })
        expect(geometry.height).toBeLessThanOrEqual(316)
        await expect(permission).toHaveCSS('background-color', mode === 'Light' ? 'rgb(251, 245, 233)' : 'rgb(48, 41, 29)')
        await bubble.locator('aside').screenshot({ path: `test-results/bubble-display-${mode.toLowerCase()}-${pixels}.png` })
        const box = await orb.boundingBox()
        await bubble.screenshot({ path: `test-results/bubble-orb-${mode.toLowerCase()}-${pixels}.png`, clip: { x: box.x - 8, y: box.y - 8, width: pixels + 24, height: pixels + 24 } })
        await orb.click()
        await orb.hover()
        await expect(bubble.locator('.orb-summary')).toBeVisible()
        expect(await bubble.locator('.orb-summary').evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})).toBe(true)
        await expect(bubble.locator('.orb-summary')).toHaveCSS('pointer-events','none')
        const summaryBox=await bubble.locator('.orb-summary').boundingBox(),orbBox=await orb.boundingBox()
        const x=Math.min(summaryBox.x,orbBox.x)-8,y=Math.min(summaryBox.y,orbBox.y)-8
        await bubble.screenshot({path:`test-results/bubble-summary-${mode.toLowerCase()}-${pixels}.png`,clip:{x,y,width:Math.max(summaryBox.x+summaryBox.width,orbBox.x+orbBox.width)-x+8,height:Math.max(summaryBox.y+summaryBox.height,orbBox.y+orbBox.height)-y+8}})
        await orb.click()
        await bubble.getByRole('button', { name: 'Bubble settings', exact: true }).click()
      }
      await bubble.getByRole('button', { name: 'Bubble settings', exact: true }).click()
    }
    // A badge is part of the same orb hit target, including the few pixels
    // outside its circular bounds; do not add a transparent overlay window.
    const hit = await badge.evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.right - 1, y: r.top + r.height / 2, owned: document.elementFromPoint(r.right - 1, r.top + r.height / 2)?.closest('.orb') === el.closest('.orb') } })
    expect(hit.owned).toBe(true)
    await bubble.mouse.click(hit.x, hit.y)
    await expect(bubble.locator('aside')).toHaveCount(0)
    await orb.click()
    await permission.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(permission.getByText('Second operation?', { exact: true })).toBeVisible()
    await expect(badge).toHaveText('1')
    expect(await order()).toEqual(initialOrder)
    await permission.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(badge).toHaveCount(0)
    await expect(orb).toHaveAttribute('aria-label', 'Session activity · 2 ready sessions · 1 running session')
    expect(await order()).toEqual(initialOrder)
    await writeFile(join(fixture.workspace, 'release-bubble'), '')
    await expect(orb).toHaveAttribute('aria-label', 'Session activity · 3 ready sessions')
    for (const handle of [handles.busy, handles.waiting, handles.ready]) await page.evaluate(handle => window.desktop.closeSession(handle), handle)
    await expect(orb).toHaveAttribute('aria-label', 'Session activity · No active sessions')
    await expect(bubble.locator('.row')).toHaveCount(0)
    await expect(bubble.getByText('No active sessions', { exact: true })).toBeVisible()
    expect(errors).toEqual([])
    expect(fixture.requests).toHaveLength(requestsBefore)
  } finally {
    await writeFile(join(fixture.workspace, 'release-bubble'), '').catch(() => {})
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
      await app.close().catch(() => {})
    }
    await fixture.dispose()
  }
})
