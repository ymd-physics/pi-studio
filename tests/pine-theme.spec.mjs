import { test, expect, _electron as electron } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

const luminance = values => values.map(value => { const s = value / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4 }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0)
const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number)
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05)

async function expectAnchoredMist(page) {
  await expect.poll(() => page.evaluate(() => {
    const column = document.querySelector('.session-view:not([hidden]) .reading-column')
    const paint = document.querySelector('.pine-backdrop')
    if (!column || !paint) return false
    const bounds = column.getBoundingClientRect(), style = getComputedStyle(paint)
    return Math.abs(parseFloat(style.getPropertyValue('--pine-read-left')) - bounds.left) < 1 &&
      Math.abs(parseFloat(style.getPropertyValue('--pine-read-right')) - bounds.right) < 1
  })).toBe(true)
}
async function expectNativeGeometry(page) {
  const difference = await page.evaluate(() => {
    const root = document.documentElement
    const nodes = ['.app', '.main', '.session-view:not([hidden]) .topbar', '.session-view:not([hidden]) .reading-column', '.session-view:not([hidden]) .composer-dock']
    // Pine deliberately gives its joined footer more room. Compare the reading
    // column in scroll-content coordinates: changing viewport height can clamp scrollTop.
    const measure = () => nodes.map(selector => {
      const el = document.querySelector(selector), r = el.getBoundingClientRect()
      if (el.classList.contains('composer-dock')) return [r.left, r.width]
      return [r.left, r.top + (el.classList.contains('reading-column') ? el.closest('.conversation').scrollTop : 0), r.width]
    })
    const themed = measure()
    root.dataset.theme = 'light'
    const native = measure()
    root.dataset.theme = 'pine'
    return nodes.map((selector, i) => ({ selector, themed: themed[i], native: native[i], error: Math.max(...themed[i].map((value, j) => Math.abs(value - native[i][j]))) }))
  })
  for (const measurement of difference) expect(measurement.error, JSON.stringify(measurement)).toBeLessThan(.3)
  expect(await page.locator('.reading-column').evaluate(el => el.getBoundingClientRect().width)).toBeLessThanOrEqual(780)
}
// Sample the actual composited background, not the source photo or average color.
async function readingContrast(page, wholeColumn = false) {
  let paragraph = page.locator('.session-view:not([hidden]) .reading-column')
  if (!wholeColumn) {
    const paragraphs = page.locator('.session-view:not([hidden]) .prose p')
    const index = await paragraphs.evaluateAll(nodes => {
      const clip = document.querySelector('.session-view:not([hidden]) .conversation').getBoundingClientRect()
      return nodes.findIndex(el => { const r = el.getBoundingClientRect(); return !el.querySelector('code,img,.katex,svg') && r.width > 0 && r.top >= clip.top && r.bottom < clip.bottom - 40 })
    })
    expect(index).toBeGreaterThanOrEqual(0)
    paragraph = paragraphs.nth(index)
  }
  const meta = await paragraph.evaluate((el, whole) => {
    const r = el.getBoundingClientRect(), clip = el.closest('.conversation').getBoundingClientRect()
    const style = getComputedStyle(el)
    const colors = [getComputedStyle(whole ? el.querySelector('.prose') : el).color]
    if (whole) colors.push(style.getPropertyValue('--muted').trim(), style.getPropertyValue('--secondary').trim())
    const result = { left: r.left, right: r.right, top: whole ? clip.top + 16 : r.top, bottom: whole ? clip.bottom - 16 : r.bottom, colors, visibility: el.style.visibility }
    el.style.visibility = 'hidden'
    return result
  }, wholeColumn)
  try {
    const image = (await page.screenshot()).toString('base64')
    return await page.evaluate(async ({ image, meta }) => {
      const picture = new Image(); picture.src = 'data:image/png;base64,' + image; await picture.decode()
      const canvas = document.createElement('canvas'); canvas.width = picture.width; canvas.height = picture.height
      const context = canvas.getContext('2d'); context.drawImage(picture, 0, 0)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
      const luminance = values => values.map(v => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4 }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
      const foreground = Math.max(...meta.colors.map(color => luminance(color.startsWith('#') ? color.slice(1).match(/../g).map(value => parseInt(value, 16)) : color.match(/[\d.]+/g).slice(0, 3).map(Number))))
      const sx = picture.width / innerWidth, sy = picture.height / innerHeight
      let minimum = Infinity
      for (let y = meta.top + 2; y < meta.bottom - 2; y += 4) for (let x = meta.left + 2; x < meta.right - 2; x += 4) {
        const offset = (Math.floor(y * sy) * picture.width + Math.floor(x * sx)) * 4
        const background = luminance(Array.from(pixels.slice(offset, offset + 3)))
        minimum = Math.min(minimum, (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05))
      }
      return minimum
    }, { image, meta })
  } finally { await paragraph.evaluate((el, value) => { el.style.visibility = value }, meta.visibility) }
}

test('Pine Shade replaces Snow Mountain, preserves native geometry, follows reading and protects terminal surfaces', async () => {
  test.setTimeout(180000)
  const longReply = Array.from({ length: 14 }, (_, i) => `## 松影长文 ${i + 1}\n\n正文与雪林保持稳定层次。This paragraph checks continuous reading, wrapping, and scrolling without moving the native reading axis.\n\nFor the oscillator, $E_n=\\hbar\\omega(n+\\frac12)$.\n\n\\[\\int_0^\\infty e^{-x^2}\\,dx=\\frac{\\sqrt{\\pi}}2\\]\n\n\u0060\u0060\u0060python\nenergy = hbar * omega * (n + 0.5)\n\u0060\u0060\u0060\n\n| Quantity | Meaning |\n| --- | --- |\n| n | Quantum number |`).join('\n\n')
  const fixture = await createFixture({ completion: body => JSON.stringify(body.messages.at(-1)).includes('PINE_LONG_REPLY') ? { delta: { content: longReply } } : undefined })
  let app
  try {
    const preferencesPath = join(fixture.dataDir, 'preferences.json')
    const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'))
    Object.assign(preferences, { language: 'zh-CN', theme: 'snow', fixedTheme: 'snow', dayTheme: 'snow', nightTheme: 'dark' })
    await writeFile(preferencesPath, JSON.stringify(preferences))
    await writeFile(join(fixture.root, '.zshrc'), `PROMPT='fixture> '\nHISTFILE=$HOME/history\nSAVEHIST=0\n`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE,
      env: { ...fixture.env, HOME: fixture.root, ZDOTDIR: fixture.root, SHELL: '/bin/zsh' } })
    const page = await app.firstWindow(), errors = []
    page.on('pageerror', error => errors.push(String(error)))
    await expect(page.getByRole('textbox', { name: '给 Pi 发消息' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'pine')
    expect((await page.evaluate(() => window.desktop.boot())).preferences).toMatchObject({ theme: 'pine', fixedTheme: 'pine', dayTheme: 'pine', nightTheme: 'dark' })
    expect(await page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(false)
    await expect(page.locator('.pine-backdrop')).toHaveCSS('pointer-events', 'none')
    expect(await page.locator('.pine-backdrop').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('.webp')
    expect(await page.locator('.pine-reading-mist').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('pine-forest-soft')
    const selected = await page.locator('.session-link.selected').evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }))
    expect(contrast(rgb(selected.color), rgb(selected.background))).toBeGreaterThanOrEqual(4.5)
    const surface = await page.locator('.reading-column').evaluate(el => ({ background: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow }))
    expect(surface).toEqual({ background: 'rgba(0, 0, 0, 0)', shadow: 'none' })
    const header = page.locator('.session-view:not([hidden]) .topbar')
    await expect(header).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    expect(await header.evaluate(el => {
      const mist = getComputedStyle(el, '::before')
      return mist.pointerEvents === 'none' && mist.bottom === '-30px' && mist.backgroundImage.includes('linear-gradient')
    })).toBe(true)
    expect(await page.locator('.pine-reading-mist').evaluate(el => getComputedStyle(el).maskImage)).toContain('radial-gradient')
    const backgroundContrasts = []
    for (const width of [1800, 1440, 1200, 1000, 760]) {
      await page.setViewportSize({ width, height: 1000 })
      await expectAnchoredMist(page); await expectNativeGeometry(page)
      const shownContrast = await readingContrast(page, true)
      expect(shownContrast, `whole reading area at ${width}px with sidebar`).toBeGreaterThanOrEqual(4.5)
      backgroundContrasts.push(shownContrast)
      expect(await page.locator('.app').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      await page.screenshot({ path: `test-results/pine-conversation-${width}.png` })
      await page.keyboard.press('Meta+b'); await expect(page.locator('.sidebar')).toHaveCount(0)
      await expectAnchoredMist(page); await expectNativeGeometry(page)
      const hiddenContrast = await readingContrast(page, true)
      expect(hiddenContrast, `whole reading area at ${width}px without sidebar`).toBeGreaterThanOrEqual(4.5)
      backgroundContrasts.push(hiddenContrast)
      await page.keyboard.press('Meta+b'); await expect(page.locator('.sidebar')).toHaveCount(1)
    }
    await page.setViewportSize({ width: 1440, height: 1000 }); await expectAnchoredMist(page)
    const measuredContrast = await readingContrast(page)
    expect(measuredContrast).toBeGreaterThanOrEqual(4.5)
    console.log('Pine paragraph / whole-reading-area minimum contrast', measuredContrast, Math.min(...backgroundContrasts))
    // Same native window/content: retain a direct old-mask/new-mask visual comparison.
    const mist = page.locator('.pine-reading-mist')
    await mist.evaluate(el => {
      const source = getComputedStyle(el).backgroundImage.slice(getComputedStyle(el).backgroundImage.lastIndexOf('url('))
      el.style.backgroundImage = `linear-gradient(rgba(240,245,238,.8),rgba(240,245,238,.8)),${source}`
      el.style.maskImage = 'linear-gradient(to right, transparent calc(var(--pine-read-left) - 150px), black calc(var(--pine-read-left) - 24px), black calc(var(--pine-read-right) + 24px), transparent calc(var(--pine-read-right) + 150px))'
    })
    try { await page.screenshot({ path: 'test-results/pine-mist-before.png' }) }
    finally { await mist.evaluate(el => { el.style.removeProperty('background-image'); el.style.removeProperty('mask-image') }) }
    await page.screenshot({ path: 'test-results/pine-mist-after.png' })
    await page.getByRole('separator', { name: '调整工作区侧栏宽度' }).press('ArrowRight')
    await expectAnchoredMist(page)
    await page.getByRole('button', { name: '显示或隐藏文件', exact: true }).click()
    await expect(page.locator('.file-panel-container')).toBeVisible(); await expectAnchoredMist(page); await expectNativeGeometry(page)
    await page.getByRole('button', { name: '显示或隐藏文件', exact: true }).click()
    const input = page.getByRole('textbox', { name: '给 Pi 发消息' })
    await input.fill('PINE_LONG_REPLY'); await input.press('Enter')
    await expect(page.getByText('松影长文 14', { exact: true })).toBeAttached()
    await expect(page.getByRole('button', { name: '停止生成', exact: true })).toHaveCount(0)
    await expectAnchoredMist(page)
    await page.locator('.conversation').evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
    await expectNativeGeometry(page)
    await page.screenshot({ path: 'test-results/pine-long-1440.png' })
    expect(await readingContrast(page)).toBeGreaterThanOrEqual(4.5)
    await page.getByRole('button', { name: '偏好设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '偏好设置', exact: true })
    await settings.getByRole('button', { name: /^主题/ }).click()
    await expect(settings.getByRole('button', { name: '松影', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(settings.getByRole('button', { name: /雪山|Snow Mountain/ })).toHaveCount(0)
    expect(await settings.locator('.pp-mini-pine').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('.webp')
    await settings.screenshot({ path: 'test-results/pine-preferences.png' })
    await settings.getByRole('button', { name: '深色', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark'); await expect(page.locator('.pine-backdrop')).toHaveCount(0)
    await expect(page.locator('.composer-shell')).toHaveCSS('display', 'contents')
    await expect(page.locator('.composer-footer')).toHaveCSS('margin-top', '10px')
    await settings.getByRole('button', { name: '松影', exact: true }).click()
    await settings.getByRole('button', { name: '自动', exact: true }).click()
    await expect(settings.getByRole('group', { name: '白天' }).getByRole('button', { name: '松影', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.emulateMedia({ colorScheme: 'dark' }); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await settings.getByRole('group', { name: '夜间' }).getByRole('button', { name: '松影', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'pine')
    await page.emulateMedia({ colorScheme: 'light' }); await expect(page.locator('html')).toHaveAttribute('data-theme', 'pine')
    await settings.getByRole('button', { name: '固定主题', exact: true }).click()
    await settings.getByRole('button', { name: '松影', exact: true }).click()
    await settings.getByRole('button', { name: '关闭偏好设置', exact: true }).click()
    const terminal = await page.evaluate(workspace => window.desktop.createTerminal(workspace), fixture.workspace)
    await page.locator(`[data-terminal-id="${terminal.id}"]`).click()
    const view = page.locator('.terminal-view:not([hidden])')
    await expect(view.locator('.xterm-rows')).toContainText('fixture>')
    await expect(view.locator('.terminal-view__shelf')).toHaveCount(0)
    expect(await view.locator('.terminal-view__output').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(238, 243, 239)')
    await view.screenshot({ path: 'test-results/pine-terminal.png' })
    await page.reload(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'pine')
    expect(JSON.parse(await readFile(preferencesPath, 'utf8')).theme).toBe('pine')
    expect(errors).toEqual([])
  } finally {
    if (app) { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {}); await app.close().catch(() => {}) }
    await fixture.dispose()
  }
})
