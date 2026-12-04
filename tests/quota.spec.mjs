import { test, expect, _electron as electron } from '@playwright/test'
import { createFixture } from './fixture.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

test('built-in quota uses native auth detection and renders safe snapshots without a usage plugin', async () => {
  const fixture = await createFixture()
  let app
  try {
    // Register a model identity without real credentials. This test never prompts
    // it; abort any accidental provider request before it can leave the fixture.
    await writeFile(join(fixture.agentDir, 'extensions/quota-model.ts'), `
      export default function(pi) {
        pi.registerProvider('openai-codex', {
          baseUrl: 'https://chatgpt.com/backend-api', api: 'openai-codex-responses', apiKey: 'fixture-only',
          models: [{ id: 'quota-fixture', name: 'Quota fixture', reasoning: true, input: ['text'],
            contextWindow: 200000, maxTokens: 2000, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0} }],
        });
        pi.on('before_provider_request', (_event, ctx) => {
          if (ctx.model?.provider === 'openai-codex') ctx.abort();
        });
      }
    `)
    app = await electron.launch({
      args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'],
      executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE,
      env: fixture.env,
    })
    const page = await app.firstWindow()
    await expect(page.getByRole('textbox', { name: 'Message Pi' })).toBeVisible()
    await expect.poll(() => page.evaluate(async () => (await window.desktop.codexUsage()).reason))
      .toBe('not-started')
    await expect(page.getByLabel('Codex subscription allowance')).toHaveCount(0)
    const requestsBefore = fixture.requests.length
    const model = page.getByLabel('Model', { exact: true })
    await model.selectOption('openai-codex/quota-fixture')
    // Native auth is inspected only after a supported model creates demand.
    await expect.poll(() => page.evaluate(async () => (await window.desktop.codexUsage()).reason))
      .toBe('no-subscription')
    // UI-only fixture data delivered over the real main/preload channel. HTTP/auth are
    // independently tested with injected credentials, never the user's subscription.
    const usage = {
      provider: 'openai-codex',
      state: 'ready',
      reason: null,
      capturedAt: Date.now(),
      stale: false,
      windows: [
        { durationSeconds: 18000, remainingPercent: 82, resetsAt: Math.floor(Date.now() / 1000) + 7200 },
        { durationSeconds: 604800, remainingPercent: 46, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400 + 3600 },
      ],
    }
    await app.evaluate(
      ({ BrowserWindow }, usage) =>
        BrowserWindow.getAllWindows()[0].webContents.send('pi:event', { type: 'desktop_codex_usage', usage }),
      usage,
    )
    const meter = page.getByLabel('Codex subscription allowance')
    await expect(meter).toContainText('82% left')
    await expect(meter).toContainText('46% left')
    await expect(meter).toContainText('Resets in')
    await expect(page.locator('.quota-refresh')).toHaveCount(0)
    const footer = page.locator('.composer-footer')
    await expect(footer).toContainText('Send')
    await expect(footer).toContainText('Codex')
    const pine = process.env.PI_DESKTOP_TEST_THEME === 'pine'
    const footerSpacing = pine ? 0 : 10
    const footerGap = () => footer.evaluate(el => el.getBoundingClientRect().top - el.parentElement.querySelector('.composer-card').getBoundingClientRect().bottom)
    await expect.poll(footerGap).toBe(footerSpacing)
    if (pine) {
      const shell = page.locator('.composer-shell')
      await expect(shell).toHaveCSS('background-color', 'rgb(245, 248, 242)')
      await expect(footer).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await expect(shell.locator('.composer-card')).toHaveCSS('box-shadow', 'none')
      for (const width of [1728, 1440, 1000, 760]) {
        await page.setViewportSize({ width, height: 1080 })
        expect(await shell.evaluate(el => {
          const bounds = el.getBoundingClientRect(), footer = el.querySelector('.composer-footer'), row = footer.getBoundingClientRect()
          return footer.scrollWidth <= footer.clientWidth + 1 && row.bottom <= bounds.bottom && row.left > bounds.left && row.right < bounds.right
        })).toBe(true)
        await page.screenshot({ path: `test-results/pine-chrome-${width}.png` })
      }
      await page.setViewportSize({ width: 1160, height: 820 })
    }
    const [quotaBox, hintsBox] = await Promise.all([meter.boundingBox(), page.locator('.composer-shortcuts').boundingBox()])
    expect(Math.abs(quotaBox.y - hintsBox.y)).toBeLessThan(10)
    await page.screenshot({ path: 'test-results/codex-quota.png' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 700))
    await expect.poll(footerGap).toBe(footerSpacing)
    const narrow = await footer.boundingBox()
    expect(await footer.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(Math.ceil(narrow.width))
    await page.screenshot({ path: 'test-results/codex-quota-narrow.png' })
    await app.evaluate(
      ({ BrowserWindow }, usage) =>
        BrowserWindow.getAllWindows()[0].webContents.send('pi:event', {
          type: 'desktop_codex_usage',
          usage: { ...usage, state: 'error', stale: true, reason: 'rate-limited' },
        }),
      usage,
    )
    await expect(meter).toContainText('Update delayed')
    await expect(meter).toContainText('46% left')
    await app.evaluate(
      ({ BrowserWindow }, usage) =>
        BrowserWindow.getAllWindows()[0].webContents.send('pi:event', {
          type: 'desktop_codex_usage',
          usage: {
            ...usage,
            state: 'unavailable',
            stale: false,
            windows: [],
            reason: 'unsupported-subscription',
          },
        }),
      usage,
    )
    await expect(meter).toContainText('Quota unavailable')
    await expect(meter).not.toContainText('% left')
    const handle = await page.evaluate(async () => (await window.desktop.snapshot()).handle)
    const setStatus = text => app.evaluate(({BrowserWindow}, [desktopSession, statusText]) =>
      BrowserWindow.getAllWindows()[0].webContents.send('pi:event', {type:'extension_ui_request', method:'setStatus', desktopSession, statusKey:'usage-test', statusText}), [handle, text])
    const status = footer.locator('.composer-status')
    await setStatus('usage error')
    await expect(status).toContainText('usage error')
    // Compare actual text, not flex boxes: only the quota label has an SVG sibling.
    const textY = locator => locator.evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el.lastChild)
      return range.getBoundingClientRect().y
    })
    expect(Math.abs(await textY(footer.locator('.quota-unavailable')) - await textY(status))).toBeLessThanOrEqual(1)
    const long = 'codex week: 45% (reset 3d 1h) · '.repeat(12).trim()
    await setStatus(long)
    await expect(status).toContainText(long)
    await expect(status).toHaveAttribute('title', long)
    expect(await status.evaluate(el => el.scrollWidth > el.clientWidth && el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true)
    await setStatus('')
    await model.selectOption('desktop-test/test-model')
    await expect(model).toBeEnabled()
    await expect(meter).toHaveCount(0)
    await expect(footer).not.toContainText('Quota unavailable')
    await expect(footer).toContainText('Send')
    await expect.poll(() => page.evaluate(async () => (await window.desktop.codexUsage()).reason))
      .toBe('stopped')
    await model.selectOption('openai-codex/quota-fixture')
    await expect.poll(() => page.evaluate(async () => (await window.desktop.codexUsage()).reason))
      .toBe('no-subscription')
    const supported = (await page.evaluate(() => window.desktop.snapshot())).handle
    await page.getByRole('button', { name: 'New session in Research', exact: true }).click()
    await page.getByRole('menuitem', { name: 'New conversation', exact: true }).click()
    await expect(page.locator(`.session-view[data-session-handle="${supported}"]`)).toBeHidden()
    const current = page.locator('.session-view:not([hidden])')
    await current.getByRole('combobox', { name: 'Model', exact: true }).selectOption('desktop-test/test-model')
    await expect.poll(() => page.evaluate(async () => (await window.desktop.snapshot()).state.model.provider))
      .toBe('desktop-test')
    // The hidden Codex session still needs polling even though this view does not.
    expect((await page.evaluate(() => window.desktop.codexUsage())).reason).toBe('no-subscription')
    await expect(meter).toHaveCount(0)
    await page.evaluate((handle) => window.desktop.closeSession(handle), supported)
    await expect.poll(() => page.evaluate(async () => (await window.desktop.codexUsage()).reason))
      .toBe('stopped')
    expect(fixture.requests).toHaveLength(requestsBefore)
  } catch (error) {
    if (app) {
      const page = await app.firstWindow()
      console.error(await page.locator('body').innerText())
    }
    throw error
  } finally {
    if (app) {
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
        .catch(() => {})
      await app.close().catch(() => {})
    }
    await fixture.dispose()
  }
})
