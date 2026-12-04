import { test, expect, _electron as electron } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('hover details keep Studio hidden and pending replies return to Studio with the draft intact', async () => {
  const f = await createFixture(); let app
  try {
    await writeFile(join(f.agentDir,'extensions/bubble.ts'), `export default function(pi){pi.registerCommand('bubble-check',{handler:async(_,ctx)=>{const yes=await ctx.ui.confirm('Allow fixture operation?','Fixture only');ctx.ui.notify('Bubble response: '+yes,'info')}})}`)
    app = await electron.launch({args:process.env.PI_DESKTOP_TEST_EXECUTABLE?[]:['.'],executablePath:process.env.PI_DESKTOP_TEST_EXECUTABLE,env:f.env})
    const page = await app.firstWindow(), input = page.getByRole('textbox',{name:'Message Pi'})
    await expect(input).toBeVisible(); await input.fill('preserve draft')
    const handle = await page.evaluate(async()=>{
      window.desktop.onEvent(e=>{if(e.type==='extension_ui_request'&&e.method==='confirm')window.__bubbleRequest=e})
      return (await window.desktop.snapshot()).handle
    })
    const opened=app.waitForEvent('window');await page.getByRole('button',{name:'Switch to desktop bubble'}).click();const b=await opened
    await expect(b.locator('.activity-rail')).toBeVisible()
    await expect.poll(()=>app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows();return w.map(x=>({bubble:x.webContents.getURL().includes('bubble.html'),visible:x.isVisible()})).sort((a,b)=>Number(a.bubble)-Number(b.bubble))})).toEqual([{bubble:false,visible:false},{bubble:true,visible:true}])
    const native = () => app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('bubble.html'));return {bounds:w.getBounds(),focused:w.isFocused(),focusable:w.isFocusable()}})
    const before=await native()
    await b.locator('[data-kind=active]').hover();await expect(b.locator('.activity-panel')).toBeVisible()
    await b.locator('.activity-panel').hover();await b.waitForTimeout(200);await expect(b.locator('.activity-panel')).toBeVisible()
    expect(await native()).toEqual(before);expect(before.focusable).toBe(false)
    await b.mouse.move(1,1);await expect(b.locator('.activity-panel')).toHaveCount(0)
    await page.evaluate(h=>{void window.desktop.command('prompt',{message:'/bubble-check'},h)},handle)
    await expect(b.locator('[data-kind=waiting] .state-count')).toHaveText('1')
    await b.locator('[data-kind=waiting]').hover();await expect(b.locator('.activity-item')).toHaveCount(1)
    await b.getByRole('button',{name:'Return to Studio',exact:true}).click()
    await expect(input).toHaveValue('preserve draft')
    await expect(page.getByRole('dialog',{name:'Allow fixture operation?'})).toBeVisible()
    await page.evaluate(()=>{const q=window.__bubbleRequest;return window.desktop.respond({type:'extension_ui_response',desktopSession:q.desktopSession,id:q.id,confirmed:true})})
    await expect(page.locator('.session-notice').filter({hasText:'Bubble response: true'})).toBeVisible()
  } finally {if(app){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{})}await f.dispose()}
})
