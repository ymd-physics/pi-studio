import { test, expect, _electron as electron } from '@playwright/test'
import { createFixture } from './fixture.mjs'

const paste = (input, text) => input.evaluate((el, text) => {
  const data = new DataTransfer(); data.setData('text/plain', text)
  el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
}, text)
const select = (input, start, end = start) => input.evaluate((el, [start, end]) => { el.focus(); el.setSelectionRange(start, end) }, [start, end])

test('long pasted drafts are compact, support native undo/copy/preview, and send complete original text', async () => {
  const f = await createFixture(); let app
  try {
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: f.env })
    const page = await app.firstWindow(), input = page.getByRole('textbox', { name: 'Message Pi' })
    await expect(input).toBeVisible()
    const first = 'PASTED_ORIGINAL_A ' + 'first original line\n'.repeat(80) + 'END_PASTED_A'
    const second = 'PASTED_ORIGINAL_B ' + 'second text '.repeat(120) + 'END_PASTED_B'
    const prefix = 'Explain:\n'
    await input.fill(prefix)
    await select(input, prefix.length)
    await paste(input, first)
    const compact = await input.inputValue()
    expect(compact).toMatch(/^Explain:\n\[Paste #1 · [\d,]+ tokens\]$/)
    expect(compact.length).toBeLessThan(100)
    await input.press('Backspace')
    await expect(input).toHaveValue(prefix)
    await input.press('Meta+z')
    await expect(input).toHaveValue(compact)
    await input.press('Meta+Shift+z')
    await expect(input).toHaveValue(prefix)
    await input.press('Meta+z')
    await expect(input).toHaveValue(compact)
    await select(input, prefix.length, compact.length)
    const copied = await input.evaluate(el => {
      const data = new DataTransfer()
      el.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
      return data.getData('text/plain')
    })
    expect(copied).toBe(first)
    const cut = await input.evaluate(el => {
      const data = new DataTransfer()
      el.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: data }))
      return data.getData('text/plain')
    })
    expect(cut).toBe(first)
    await expect(input).toHaveValue(prefix)
    await input.press('Meta+z')
    await expect(input).toHaveValue(compact)
    // Real pointer double-click previews the original without expanding the
    // conversation input or creating another text-editing transaction.
    const point = await input.evaluate(el => {
      const style = getComputedStyle(el)
      return { x: parseFloat(style.paddingLeft) + 20, y: parseFloat(style.paddingTop) + parseFloat(style.lineHeight) * 1.5 }
    })
    await input.dblclick({ position: point })
    const dialog = page.getByRole('dialog', { name: 'Pasted text', exact: true })
    const original = dialog.getByRole('textbox', { name: 'Pasted text content' })
    await expect(original).toHaveValue(first)
    await expect(original).toHaveAttribute('readonly', '')
    await dialog.getByRole('button', { name: 'Close pasted text', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(input).toHaveValue(compact)
    await select(input, compact.length)
    await page.keyboard.insertText('\nThen:\n')
    await expect(input).toHaveValue(compact + '\nThen:\n')
    await paste(input, second)
    await expect(input).toHaveValue(new RegExp('\\[Paste #2 · [\\d,]+ tokens\\]$'))
    const full = prefix + first + '\nThen:\n' + second
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('pi:draft:')).map(key => localStorage.getItem(key)))).toContain(full)
    await input.screenshot({ path: 'test-results/long-paste-compact.png' })
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(input).toHaveValue('')
    await expect.poll(() => f.requests.length).toBe(2)
    await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0)
    const user = f.requests.at(-1).messages.filter(m => m.role === 'user').at(-1)
    const sent = typeof user.content === 'string' ? user.content : user.content.map(block => block.text || '').join('')
    expect(sent).toBe(full)
    const displayed = page.locator('.user-message').last()
    await expect(displayed).toContainText('PASTED_ORIGINAL_A')
    await expect(displayed).toContainText('END_PASTED_A')
    await expect(displayed).toContainText('PASTED_ORIGINAL_B')
    await expect(displayed).toContainText('END_PASTED_B')
    expect(await displayed.textContent()).not.toContain('[Paste #')
    // Saved drafts contain raw text, so a full page reload cannot lose content.
    await paste(input, first)
    await expect(input).toHaveValue(/\[Paste #1 ·/)
    await page.reload()
    await expect(input).toHaveValue(first)
  } finally {
    if (app) { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {}) }
    await f.dispose()
  }
})
