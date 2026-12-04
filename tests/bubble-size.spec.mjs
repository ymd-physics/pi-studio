import { test, expect, _electron as electron } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('Preferences previews all three actual rail sizes; native hover, drag and persistence use the selected scale', async () => {
  const fixture = await createFixture()
  let app
  const launch = async () => {
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    return page
  }
  const stop = async () => {
    if (!app) return
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {})
    await app.close().catch(() => {}); app = undefined
  }
  const enter = async page => {
    const opened = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Switch to desktop bubble' }).click()
    const bubble = await opened
    await expect(bubble.locator('.activity-rail')).toBeVisible()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('bubble.html')).isVisible())).toBe(false)
    return bubble
  }
  try {
    let page = await launch()
    for (const [size, label, scale] of [['small', 'Small', 1], ['standard', 'Standard', 1.25], ['medium', 'Medium', 1.5]]) {
      await page.getByRole('button', { name: 'Preferences', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Preferences', exact: true })
      await dialog.getByRole('button', { name: /^Floating window/ }).click()
      await dialog.getByRole('button', { name: label, exact: true }).click()
      const preview = dialog.getByRole('img', { name: 'Floating window preview' })
      await expect(preview).toHaveAttribute('data-size', size)
      await expect(preview.locator('.state-button')).toHaveCount(6)
      const rail = await preview.locator('.activity-rail').boundingBox()
      expect(rail.width).toBeCloseTo(52 * scale, 1)
      expect(rail.height).toBeCloseTo(238 * scale, 1)
      // Measure the stationary glyph: a rotating square SVG's axis-aligned
      // bounding box changes with animation angle even at a fixed CSS size.
      const icon = await preview.locator('[data-kind=active] svg').boundingBox()
      expect(icon.width).toBeCloseTo(10.8 * scale, 1)
      await preview.screenshot({ path: `test-results/status-rail-size-${size}.png` })
      await expect.poll(async () => JSON.parse(await readFile(join(fixture.dataDir, 'preferences.json'), 'utf8')).bubbleSize).toBe(size)
      await dialog.getByRole('button', { name: 'Close preferences' }).click()
      const bubble = await enter(page), actualRail = bubble.locator('.activity-rail')
      await expect.poll(async () => (await actualRail.boundingBox()).width).toBeCloseTo(rail.width, 1)
      const ready = bubble.locator('[data-kind=active]')
      await ready.hover()
      const panel = bubble.locator('.activity-panel')
      await expect(panel).toBeVisible()
      expect((await panel.boundingBox()).width).toBeCloseTo(296 * scale, 1)
      await bubble.mouse.move((await panel.boundingBox()).x + 20, (await panel.boundingBox()).y + 20, { steps: 8 })
      await expect(panel).toBeVisible()
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('bubble.html')).isFocusable())).toBe(false)
      if (size === 'medium') {
        const before = await actualRail.boundingBox(), grip = await bubble.locator('.drag-handle').boundingBox()
        await bubble.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
        await bubble.mouse.down(); await bubble.waitForTimeout(220)
        await bubble.mouse.move(grip.x + grip.width / 2 - 60, grip.y + grip.height / 2, { steps: 6 }); await bubble.mouse.up()
        await expect.poll(async () => (await actualRail.boundingBox()).x).toBeLessThan(before.x - 30)
      }
      await bubble.getByRole('button', { name: 'Return to Studio', exact: true }).click()
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
    }
    await stop(); page = await launch()
    expect((await page.evaluate(() => window.desktop.boot())).preferences.bubbleSize).toBe('medium')
    const reopened = await enter(page)
    await expect.poll(async () => (await reopened.locator('.activity-rail').boundingBox()).width).toBe(78)
  } finally { await stop(); await fixture.dispose() }
})
