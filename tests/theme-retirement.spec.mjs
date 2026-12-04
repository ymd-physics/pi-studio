import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('saved Grove preferences fall back to Light and Grove is absent from fixed and automatic choices', async () => {
  const fixture = await createFixture()
  let app
  try {
    const file = join(fixture.dataDir, 'preferences.json')
    const preferences = JSON.parse(await readFile(file, 'utf8'))
    Object.assign(preferences, { theme: 'celadon', fixedTheme: 'celadon', dayTheme: 'celadon', nightTheme: 'celadon' })
    await writeFile(file, JSON.stringify(preferences))
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    expect((await page.evaluate(() => window.desktop.boot())).preferences).toMatchObject({ theme: 'light', fixedTheme: 'light', dayTheme: 'light', nightTheme: 'light' })
    await page.getByRole('button', { name: 'Preferences', exact: true }).click()
    await page.getByRole('button', { name: /^Theme/ }).click()
    const panel = page.getByRole('dialog', { name: 'Preferences', exact: true })
    await expect(panel.locator('.pp-theme-grid button')).toHaveText(['Light', 'Pine Shade', 'Dark', 'Starfield'])
    await expect(panel.getByRole('button', { name: /Grove|晨林/ })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Dark', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await panel.getByRole('button', { name: 'Automatic', exact: true }).click()
    await expect(panel.getByRole('group', { name: 'Daytime' }).locator('.pp-theme-grid button')).toHaveText(['Light', 'Pine Shade', 'Dark', 'Starfield'])
    await expect(panel.getByRole('group', { name: 'Nighttime' }).locator('.pp-theme-grid button')).toHaveText(['Light', 'Pine Shade', 'Dark', 'Starfield'])
    await expect.poll(async () => {
      const saved = JSON.parse(await readFile(file, 'utf8'))
      return ['theme', 'fixedTheme', 'dayTheme', 'nightTheme'].some(key => saved[key] === 'celadon')
    }).toBe(false)
  } finally {
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {})
      await app.close().catch(() => {})
    }
    await fixture.dispose()
  }
})
