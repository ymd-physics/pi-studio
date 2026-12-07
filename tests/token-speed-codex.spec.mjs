import { test, expect, _electron as electron } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

test('native Codex tool-argument deltas produce a live rate, excluding actual tool execution', async () => {
  const fixture = await createFixture(); let app
  try {
    // Real installed Codex decoder, entirely offline: no real key, account,
    // WebSocket or remote fetch. Most output here is model-generated tool JSON.
    await writeFile(join(fixture.agentDir, 'extensions/offline-codex-speed.ts'), `
export default function(pi) {
  const originalFetch = globalThis.fetch;
  globalThis.WebSocket = class { constructor() { throw new Error('Offline Codex fixture: SSE only'); } };
  const token = 'x.' + Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:'fixture-account'}})).toString('base64url') + '.x';
  pi.registerProvider('openai-codex', {baseUrl:'https://chatgpt.com/backend-api', api:'openai-codex-responses', apiKey:token,
    models:[{id:'speed-fixture',name:'Offline Codex speed',reasoning:true,input:['text'],contextWindow:200000,maxTokens:4096,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]});
  pi.on('tool_execution_start', (_,ctx) => ctx.ui.notify('Offline tool executing','info'));
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url,options);
    if (String(url) !== 'https://chatgpt.com/backend-api/codex/responses') throw new Error('Offline fixture blocked network');
    const call = ++calls, id = 'resp_speed_' + call;
    return new Response(new ReadableStream({async start(controller) {
      const send = event => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\\n\\n'));
      send({type:'response.created',response:{id,status:'in_progress',model:'speed-fixture',output:[]}});
      if (call === 1) {
        const item = {type:'function_call',id:'fc_speed',call_id:'call_speed',name:'bash',arguments:''};
        send({type:'response.output_item.added',output_index:0,item});
        const args = JSON.stringify({command:"sleep 2; printf 'codex-speed-ok' # " + 'generated argument text '.repeat(80)});
        for(let offset=0;offset<args.length;offset+=64) {
          send({type:'response.function_call_arguments.delta',output_index:0,delta:args.slice(offset,offset+64)});
          await new Promise(resolve=>setTimeout(resolve,90));
        }
        item.arguments=args;
        send({type:'response.output_item.done',output_index:0,item});
        send({type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:100,output_tokens:600,output_tokens_details:{reasoning_tokens:100}}}});
      } else {
        const item = {type:'message',id:'msg_speed',role:'assistant',status:'in_progress',content:[]};
        send({type:'response.output_item.added',output_index:0,item});
        send({type:'response.output_text.delta',output_index:0,content_index:0,delta:'Offline Codex '});
        await new Promise(resolve=>setTimeout(resolve,150));
        send({type:'response.output_text.delta',output_index:0,content_index:0,delta:'completed.'});
        await new Promise(resolve=>setTimeout(resolve,150));
        item.status='completed'; item.content=[{type:'output_text',text:'Offline Codex completed.',annotations:[]}];
        send({type:'response.output_item.done',output_index:0,item});
        send({type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:200,output_tokens:20}}});
      }
      controller.close();
    }}), {headers:{'content-type':'text/event-stream'}});
  };
}`)
    app = await electron.launch({args:process.env.PI_DESKTOP_TEST_EXECUTABLE?[]:['.'],executablePath:process.env.PI_DESKTOP_TEST_EXECUTABLE,env:fixture.env})
    const page = await app.firstWindow(), input = page.getByRole('textbox',{name:'Message Pi'})
    await expect(input).toBeVisible()
    await page.getByLabel('Model',{exact:true}).selectOption('openai-codex/speed-fixture')
    await expect(page.getByLabel('Model',{exact:true})).toBeEnabled()
    await input.fill('Run the offline Codex speed fixture'); await input.press('Enter')
    const rate = page.locator('.working-speed-number')
    await expect(rate).toBeVisible()
    await expect.poll(async () => Number(await rate.textContent())).toBeGreaterThan(10)
    await page.locator('.working').screenshot({path:'test-results/live-token-speed-codex.png'})
    await expect(page.locator('.session-notice').filter({hasText:'Offline tool executing'})).toBeVisible()
    await expect(page.locator('.working-speed')).toHaveCount(0)
    await expect(page.getByText('Offline Codex completed.',{exact:true})).toBeVisible()
    await expect(page.locator('.working')).toHaveCount(0)
    const metrics = page.getByLabel('Response statistics').last()
    await expect(metrics).toContainText('out 620')
    expect(await page.locator('.working [title]').count()).toBe(0)
  } finally {
    if(app) {await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy())).catch(()=>{});await app.close().catch(()=>{})}
    await fixture.dispose()
  }
})
