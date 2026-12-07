import { test, expect, _electron as electron } from '@playwright/test'
import { createFixture } from './fixture.mjs'

test('live integer token speed uses compact separators and hides its entire group when narrow', async () => {
  let released = false, app
  const fixture = await createFixture({ beforeFinalChunk: async (text, emit) => {
    if (!text.includes('STREAM_SPEED_FIXTURE')) return
    for (let i = 0; i < 400 && !released; i++) {
      emit('A little streaming text. ')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  } })
  try {
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow(), input = page.getByRole('textbox', { name: 'Message Pi' })
    await expect(input).toBeVisible()
    await input.fill('STREAM_SPEED_FIXTURE'); await input.press('Enter')
    const row = page.locator('.working'), speed = row.locator('.working-speed')
    await expect(speed).toBeVisible()
    await expect(speed.locator('.working-speed-number')).toHaveText(/^\d+$/)
    await expect(speed.locator('small')).toHaveText('tok/s')
    await expect(row).toHaveAttribute('data-speed-hidden', 'false')
    await expect(row).not.toContainText('…')
    expect(await row.locator('[title]').count()).toBe(0)
    const dimensions = await row.evaluate(el => {
      const label = el.querySelector('.working-label').getBoundingClientRect(), value = el.querySelector('.working-speed').getBoundingClientRect()
      const dots = [...el.querySelectorAll('.working-separator')].map(dot => ({left:getComputedStyle(dot).marginLeft,right:getComputedStyle(dot).marginRight}))
      return { width:label.width + value.width, dots, height:el.getBoundingClientRect().height }
    })
    expect(dimensions.dots).toEqual([{left:'6px',right:'6px'},{left:'6px',right:'6px'}])
    await row.screenshot({ path:'test-results/live-token-speed.png' })
    await row.evaluate((el, width) => { el.style.width = width + 'px' }, Math.ceil(dimensions.width + 4))
    await expect(speed).toBeVisible()
    await row.evaluate((el, width) => { el.style.width = width + 'px' }, Math.floor(dimensions.width - 4))
    await expect(row).toHaveAttribute('data-speed-hidden', 'true')
    await expect(speed).toBeHidden()
    await expect(row.locator('.working-separator:visible')).toHaveCount(1)
    await expect(row.locator('.working-label')).toBeVisible()
    expect((await row.boundingBox()).height).toBe(dimensions.height)
    await row.evaluate(el => { el.style.width = '' })
    await expect(row).toHaveAttribute('data-speed-hidden', 'false')
    await expect(speed).toBeVisible()
    await page.getByRole('button', {name:'Preferences',exact:true}).click()
    await page.getByRole('button', {name:/^Language/}).click()
    await page.getByRole('button', {name:'简体中文'}).click()
    await page.getByRole('button', {name:'关闭偏好设置'}).click()
    await expect(row.locator('.working-progress')).toHaveText(/^工作中·\d+s$/)
    await expect(speed.locator('small')).toHaveText('词元/秒')
    await row.screenshot({path:'test-results/live-token-speed-zh.png'})
    released = true
    await expect(row).toHaveCount(0)
    await expect(page.locator('.run-metrics').last()).toBeVisible()
  } finally {
    released = true
    if (app) { await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {}) }
    await fixture.dispose()
  }
})
