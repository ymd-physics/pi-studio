import { test, expect, _electron as electron } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('six live groups follow terminals, Studio themes and hover without focusing or resizing the native frame', async () => {
  const f = await createFixture(); let app
  try {
    await writeFile(join(f.agentDir,'extensions/group-display.ts'), `import { access } from 'node:fs/promises'
export default function(pi) {
 pi.registerCommand('group-hold',{handler:async(_,ctx)=>{while(true){try{await access(ctx.cwd+'/release-group');return}catch{}await new Promise(r=>setTimeout(r,50))}}})
 pi.registerCommand('group-ask',{handler:async(_,ctx)=>{await ctx.ui.confirm('Fixture confirmation?','Fixture only')}})
 pi.registerCommand('group-children',{handler:async(_,ctx)=>ctx.ui.setWidget('__pi_desktop_subagents_v1__',[JSON.stringify({availability:'available',updatedAt:Date.now(),agents:[{id:'1',name:'One',state:'running'},{id:'2',name:'Two',state:'queued'}]})])})
}`)
    app=await electron.launch({args:process.env.PI_DESKTOP_TEST_EXECUTABLE?[]:['.'],executablePath:process.env.PI_DESKTOP_TEST_EXECUTABLE,env:{...f.env,HOME:f.root,ZDOTDIR:f.root,SHELL:'/bin/zsh'}})
    const page=await app.firstWindow();await expect(page.getByRole('textbox',{name:'Message Pi'})).toBeVisible()
    const owners=await page.evaluate(async workspace=>{
      const busy=await window.desktop.open(workspace),child=await window.desktop.open(workspace),waiting=await window.desktop.open(workspace)
      await window.desktop.command('set_session_name',{name:'Child parent'},child.handle)
      await window.desktop.command('prompt',{message:'/group-children'},child.handle)
      void window.desktop.command('prompt',{message:'/group-hold'},busy.handle)
      void window.desktop.command('prompt',{message:'/group-ask'},waiting.handle)
      const normal=await window.desktop.createTerminal(workspace),running=await window.desktop.createTerminal(workspace)
      return {normal:normal.id,running:running.id}
    },f.workspace)
    await expect.poll(()=>page.evaluate(()=>window.desktop.terminals().then(ts=>ts.every(t=>t.state==='ready')))).toBe(true)
    await page.evaluate(id=>window.desktop.terminal.write(id,'while [[ ! -f release-terminal-group ]]; do sleep 0.1; done\r'),owners.running)
    await expect.poll(()=>page.evaluate(()=>window.desktop.terminals().then(ts=>ts.some(t=>t.state==='running')))).toBe(true)
    const opened=app.waitForEvent('window');await page.getByRole('button',{name:'Switch to desktop bubble'}).click();const b=await opened
    const errors=[];b.on('pageerror',e=>errors.push(String(e)))
    await expect(b.locator('.state-button')).toHaveCount(6)
    await expect(b.locator('[data-kind=subagents] .state-count')).toHaveText('1')
    await expect(b.locator('[data-kind=waiting] .state-count')).toHaveText('1')
    await expect(b.locator('[data-kind=terminal] .state-count')).toHaveText('1')
    await expect(b.locator('[data-kind=terminalRunning] .terminal-progress-corner')).toHaveCount(1)
    await expect(b.locator('.orb,.ring,.settings,[title]')).toHaveCount(0)
    const native=()=>app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('bubble.html'));return {bounds:w.getBounds(),focused:w.isFocused(),focusable:w.isFocusable()}})
    const before=await native();expect(before.focusable).toBe(false)
    await b.locator('[data-kind=subagents]').hover();await expect(b.locator('.activity-item')).toContainText('Child parent')
    await b.locator('.activity-panel').hover();await b.waitForTimeout(200);await expect(b.locator('.activity-panel')).toBeVisible()
    expect(await native()).toEqual(before)
    await b.mouse.move(1,1);await expect(b.locator('.activity-panel')).toHaveCount(0)
    for(const theme of ['pine','dark','ocean','light']) {
      await page.evaluate(theme=>window.desktop.preferences({theme}),theme)
      await expect(b.locator('html')).toHaveAttribute('data-theme',theme)
      await b.locator('[data-kind=terminalRunning]').hover();await expect(b.locator('.activity-item')).toHaveCount(1)
      await b.screenshot({path:`test-results/status-rail-${theme}.png`})
    }
    await writeFile(join(f.workspace,'release-terminal-group'),'')
    await expect(b.locator('[data-kind=terminalRunning]')).toHaveCount(0)
    await expect(b.locator('[data-kind=terminal] .state-count')).toHaveText('2')
    await page.evaluate(id=>window.desktop.renameTerminal(id,'Idle renamed'),owners.normal)
    await b.locator('[data-kind=terminal]').hover();await expect(b.locator('.activity-list')).toContainText('Idle renamed')
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1})})
    await page.evaluate(id=>window.desktop.closeTerminal(id),owners.normal)
    await expect(b.locator('[data-kind=terminal] .state-count')).toHaveText('1')
    expect(errors).toEqual([])
  } finally {
    await Promise.all(['release-group','release-terminal-group'].map(name=>writeFile(join(f.workspace,name),'').catch(()=>{})))
    if(app){await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{})}
    await f.dispose()
  }
})
