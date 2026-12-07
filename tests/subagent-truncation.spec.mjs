import { test, expect, _electron as electron } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('truncated workflow status recovers the last two of ten children through the native bridge', async () => {
  const fixture = await createFixture(), seededRequests = fixture.requests.length; let app
  try {
    // Exercise the actual desktop bridge, RPC, backend and renderer using the
    // plugin's public v1 payload shapes. No real children/providers are launched.
    await writeFile(join(fixture.agentDir, 'extensions/truncated-workflow.ts'), `export default function(pi) {
      let phase = 'running';
      const oldEnd = Date.now() - 20000;
      pi.events.on('subagents:rpc:v1:request', request => {
        if (request.method !== 'status') return;
        const done = Array.from({length:8}, (_,i) => ({id:'thinker-' + i, kind:'step', agent:'Thinker ' + i, state:'complete', endedAt:oldEnd}));
        const summary = {version:1, workflowRunId:'fixture-workflow', inventoryComplete:phase === 'complete', workflowState:phase === 'complete' ? 'completed' : 'running', children:[
          ...done.map(child => ({childId:child.id, agent:child.agent, state:'completed'})),
          ...['Law reviewer','Transport reviewer'].map((agent,i) => ({childId:'reviewer-' + i, agent, state:phase === 'complete' ? 'completed' : 'running', model:'desktop-test/test-model', thinking:'high', ...(phase === 'complete' ? {} : {activity:{currentTool:'read', toolCount:4, durationMs:5000}})}))
        ]};
        pi.events.emit('subagents:rpc:v1:reply:' + request.requestId, {success:true, data:{
          asyncSnapshot:{kind:'pi-subagents.async-status-snapshot', version:1, caps:{maxChildrenPerNode:8}, omitted:{runs:0,children:2}, runs:[{id:'fixture-workflow',kind:'workflow',state:phase === 'complete' ? 'complete' : 'running',startedAt:oldEnd - 10000,children:done}]},
          ...(request.params?.id === 'fixture-workflow' && phase !== 'unavailable' ? {details:{workflowChildren:summary}} : {})
        }});
      });
      pi.on('session_start', () => pi.events.emit('subagents:rpc:v1:ready', {version:1,capabilities:{statusProjection:{untargeted:'in-memory-when-ready'}}}));
      pi.registerCommand('workflow-phase', {handler: async args => {phase=args; pi.events.emit('subagent:jobs-changed',{version:1});}});
    }`)
    app = await electron.launch({ args: process.env.PI_DESKTOP_TEST_EXECUTABLE ? [] : ['.'], executablePath: process.env.PI_DESKTOP_TEST_EXECUTABLE, env: fixture.env })
    const page = await app.firstWindow(), input = page.getByRole('textbox', { name: 'Message Pi' })
    await expect(input).toBeVisible()
    const initial = await page.evaluate(() => window.desktop.snapshot()), handle = initial.handle
    const native = () => page.evaluate(handle => window.desktop.snapshot(handle), handle)
    const shelf = page.getByRole('region', { name: 'Subagent activity' })
    await expect(shelf).toBeVisible()
    await expect(shelf.locator('.subagent-focus-counts')).toHaveText('2 running · 0 queued · 2 total')
    await expect(shelf.locator('.subagent-focus-name')).toHaveText('Law reviewer')
    await expect(shelf).toContainText('desktop-test/test-model')
    await shelf.getByRole('button', { name: 'Next agent' }).click()
    await expect(shelf.locator('.subagent-focus-name')).toHaveText('Transport reviewer')
    expect((await native()).subagents.omitted).toBe(0)
    expect((await native()).state.isStreaming).toBe(false)
    await expect(page.locator('.session-link.selected')).toHaveAttribute('data-status', 'subagents')
    await input.fill('Keep this unsent workflow draft.')
    const phase = value => page.evaluate(({handle,value}) => window.desktop.command('prompt', {message:'/workflow-phase ' + value}, handle), {handle,value})
    await phase('unavailable')
    await expect(shelf).toContainText('2 more not reported')
    await expect(shelf).toContainText('The native status snapshot is incomplete.')
    await expect(shelf.locator('article')).toHaveCount(0)
    await expect(input).toHaveValue('Keep this unsent workflow draft.')
    await phase('running')
    await expect(shelf.locator('.subagent-focus-counts')).toHaveText('2 running · 0 queued · 2 total')
    await phase('complete')
    await expect(shelf.locator('.subagent-focus-state')).toHaveText('Complete')
    await expect.poll(async () => (await native()).subagents.agents.map(a => a.state)).toEqual(['complete','complete'])
    await expect(page.locator('.session-link.selected')).toHaveAttribute('data-status', 'active')
    await expect(shelf).toBeHidden({timeout:15000})
    await expect(input).toHaveValue('Keep this unsent workflow draft.')
    expect(fixture.requests).toHaveLength(seededRequests)
  } finally {
    if (app) { await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {}); await app.close().catch(() => {}) }
    await fixture.dispose()
  }
})
