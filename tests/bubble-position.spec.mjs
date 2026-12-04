import { test, expect, _electron as electron } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('handle drag clamps, hover opens inward and the saved rail position survives restart', async () => {
  const f=await createFixture();let app
  const launch=async()=>{app=await electron.launch({args:process.env.PI_DESKTOP_TEST_EXECUTABLE?[]:['.'],executablePath:process.env.PI_DESKTOP_TEST_EXECUTABLE,env:f.env});return app.firstWindow()}
  const stop=async()=>{if(app){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{});app=undefined}}
  const enter=async page=>{const opened=app.waitForEvent('window');await page.getByRole('button',{name:'Switch to desktop bubble'}).click();const b=await opened;await expect(b.locator('.activity-rail')).toBeVisible();await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>!w.webContents.getURL().includes('bubble.html')).isVisible())).toBe(false);return b}
  const bounds=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('bubble.html')).getBounds())
  try {
    const page=await launch();await expect(page.getByRole('textbox',{name:'Message Pi'})).toBeVisible()
    const b=await enter(page), handle=b.locator('.drag-handle'), rail=b.locator('.activity-rail')
    const before=await rail.boundingBox(), grip=await handle.boundingBox()
    await b.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);await b.mouse.down();await b.waitForTimeout(220)
    await b.mouse.move(grip.x+grip.width/2-60,grip.y+grip.height/2,{steps:6});await b.mouse.up()
    await expect.poll(async()=>Math.round((await rail.boundingBox()).x)).toBeLessThan(Math.round(before.x)-30)
    const initial=await bounds(), r=await rail.boundingBox(), area=await app.evaluate(({screen},r)=>screen.getDisplayMatching(r).workArea,initial)
    await b.evaluate(async({initial,r,area})=>{const start={x:initial.x+r.x+26,y:initial.y+r.y+16},end={x:area.x-100,y:area.y+area.height+100};await window.bubble.drag('start',start);await window.bubble.drag('move',end);await window.bubble.drag('end',end)}, {initial,r,area})
    const saved=JSON.parse(await readFile(join(f.dataDir,'bubble-position.json'),'utf8'))
    expect(saved.x).toBe(area.x+16)
    const final=await rail.boundingBox(),frame=await bounds()
    expect(saved.y+final.height).toBe(area.y+area.height-16)
    expect({x:frame.x+final.x,y:frame.y+final.y}).toEqual(saved)
    await b.locator('[data-kind=active]').hover();await expect(b.locator('.activity-panel')).toHaveAttribute('data-side','right')
    const panel=await b.locator('.activity-panel').boundingBox()
    expect(panel.x).toBeGreaterThan(final.x+final.width)
    await b.getByRole('button',{name:'Return to Studio',exact:true}).click()
    await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)).toBe(1)
    await stop();const second=await launch();await expect(second.getByRole('textbox',{name:'Message Pi'})).toBeVisible();const b2=await enter(second)
    await expect.poll(async()=>{const f=await bounds(),r=await b2.locator('.activity-rail').boundingBox();return{x:f.x+r.x,y:f.y+r.y}}).toEqual(saved)
  } finally {await stop();await f.dispose()}
})
