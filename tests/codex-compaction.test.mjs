// Offline integration against an explicitly selected installed SDK, never its auth/session data.
// PI_CORE_ROOT=/absolute/pi-coding-agent node --test tests/codex-compaction.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { compactionPolicyOverride } from '../resources/desktop-rpc.mjs'
const core = process.env.PI_CORE_ROOT
if (!core) throw new Error('Set PI_CORE_ROOT to a reviewed installed Pi SDK')
const require = createRequire(join(core, 'package.json'))
const { createJiti } = require('jiti')
const jiti = createJiti(import.meta.url, {
  alias: {
    '@earendil-works/pi-coding-agent': join(core, 'dist/index.js'),
    '@earendil-works/pi-ai': resolve(core, '../pi-ai/dist/index.js'),
  },
})
const extension = await jiti.import(resolve('resources/codex-compaction/index.ts'))
const helper = await jiti.import(resolve('resources/codex-compaction/native-compaction.ts'))
const { SessionManager } = await import(pathToFileURL(join(core, 'dist/index.js')))
const model = {
  provider: 'openai-codex',
  api: 'openai-codex-responses',
  id: 'gpt-5.4',
  baseUrl: 'https://chatgpt.com/backend-api',
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
}
const key = Symbol.for('pi-desktop.compaction-policy')
const token = `x.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'test-account' } })).toString('base64url')}.x`
const wireTool = { type: 'function', name: 'read', parameters: { type: 'object' }, strict: true }
function sse() {
  return new Response(
    'data: ' +
      JSON.stringify({
        type: 'response.output_item.done',
        item: { type: 'compaction', encrypted_content: 'offline-checkpoint' },
      }) +
      '\n\ndata: ' +
      JSON.stringify({
        type: 'response.completed',
        response: { usage: { input_tokens: 800, output_tokens: 40, total_tokens: 840 } },
      }) +
      '\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
}
function harness() {
  globalThis[key] = { externalCompaction: false, externalReplay: false }
  const handlers = new Map(),
    notices = [],
    statuses = []
  let aborted = false
  const sessionManager = SessionManager.inMemory('/tmp/codex-compaction-test')
  sessionManager.appendMessage({ role: 'user', content: 'Preserve the research goal.', timestamp: 1 })
  sessionManager.appendMessage({
    role: 'assistant',
    content: [{ type: 'text', text: 'Initial answer' }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: model.cost },
    stopReason: 'stop',
    timestamp: 2,
  })
  const pi = {
    on: (name, fn) => handlers.set(name, fn),
    getAllTools: () => [{ name: 'read', description: 'Read file', parameters: { type: 'object' } }],
    getActiveTools: () => ['read'],
  }
  const ctx = {
    model,
    sessionManager,
    getSystemPrompt: () => 'You are Pi.',
    abort: () => {
      aborted = true
    },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }) },
    ui: {
      notify: (message, type) => notices.push({ message, type }),
      setStatus: (name, text) => statuses.push({ name, text }),
    },
  }
  extension.default(pi)
  const compact = (signal = new AbortController().signal, reason = 'manual') =>
    handlers.get('session_before_compact')(
      {
        branchEntries: sessionManager.getBranch(),
        preparation: { firstKeptEntryId: sessionManager.getBranch()[0].id, tokensBefore: 120000 },
        reason,
        willRetry: reason === 'overflow',
        signal,
      },
      ctx,
    )
  return {
    handlers,
    ctx,
    compact,
    notices,
    statuses,
    get aborted() {
      return aborted
    },
  }
}

test('exact version/API/endpoint admission; no generic OpenAI widening', () => {
  for (const version of ['1.4.0', '1.5.0', 'v1.4.1', '2.0.0'])
    assert.equal(extension.supportedHost(version), true)
  for (const version of ['1.3.99', '0.99.0', '1.4.0-beta.1', 'unknown'])
    assert.equal(extension.supportedHost(version), false)
  assert.equal(extension.supportedModel(model), true)
  for (const other of [
    { ...model, provider: 'openai', api: 'openai-responses' },
    { ...model, baseUrl: 'https://evil.test/backend-api' },
    { ...model, baseUrl: 'https://chatgpt.com.evil.test/backend-api' },
    { ...model, baseUrl: 'http://chatgpt.com/backend-api' },
  ])
    assert.equal(extension.supportedModel(other), false)
})
test('native hook saves/replays compatible checkpoint and current permission-filtered tools', async () => {
  const h = harness(),
    original = globalThis.fetch,
    calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) })
    return sse()
  }
  try {
    const result = await h.compact()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].options.redirect, 'manual')
    assert.equal(calls[0].body.input.at(-1).type, 'compaction_trigger')
    assert.equal(result.compaction.details.kind, helper.NATIVE_COMPACTION_KIND)
    assert.equal(result.compaction.tokensBefore, 120000)
    assert.equal(result.compaction.usage.output, 40) // generation usage, NOT post-compaction context size
    const c = result.compaction
    h.ctx.sessionManager.appendCompaction(
      c.summary,
      c.firstKeptEntryId,
      c.tokensBefore,
      c.details,
      true,
      c.usage,
    )
    await h.handlers.get('session_compact')({ compactionEntry: { details: c.details } }, h.ctx)
    assert.match(h.statuses.at(-1).text, /OpenAI Codex.*complete/)
    h.ctx.sessionManager.appendMessage({ role: 'user', content: 'Next question', timestamp: 3 })
    const payload = h.handlers.get('before_provider_request')(
      {
        payload: {
          input: [{ type: 'additional_tools', tools: [wireTool, { ...wireTool, name: 'write' }] }],
          previous_response_id: 'old',
        },
      },
      h.ctx,
    )
    assert.equal(payload.input.filter((i) => i.type === 'compaction').length, 1)
    assert.deepEqual(payload.input.at(-1).tools, [wireTool])
    assert.equal(payload.previous_response_id, undefined)
    assert.ok(JSON.stringify(payload).includes('Next question'))
    // A fresh extension instance (resume/reload/fork) must rebuild from native entries, not memory.
    const fresh = harness()
    fresh.ctx.sessionManager = h.ctx.sessionManager
    const restored = fresh.handlers.get('before_provider_request')(
      { payload: { input: [{ type: 'additional_tools', tools: [wireTool] }] } },
      fresh.ctx,
    )
    assert.deepEqual(restored.input, payload.input)
    h.ctx.model = { ...model, id: 'different' }
    h.handlers.get('before_provider_request')({ payload: { input: [] } }, h.ctx)
    assert.equal(h.aborted, true)
    assert.deepEqual(await h.compact(), { cancel: true })
    assert.equal(calls.length, 1)
  } finally {
    globalThis.fetch = original
  }
})
for (const [limit, expected] of [
  [undefined, undefined], [1, 20000], [4096, 20000], [19999, 20000],
  [20000, 20000], [32768, 32768], [128000, 128000],
]) {
  test(`compaction output budget ${limit ?? 'omitted'} satisfies the trigger minimum without changing normal generation`, () => {
    const normal = {
      model: 'gpt-6.3-astra', reasoning: { effort: 'high' },
      input: [{ role: 'user', content: 'Keep this context' }],
      ...(limit === undefined ? {} : { max_output_tokens: limit }),
    }
    const cached = helper.stripInputFromPayload(normal)
    const before = structuredClone({ normal, cached })
    const body = helper.buildCompactionRequestBody({
      model: { ...model, id: normal.model }, input: normal.input, basePayload: cached,
      instructions: 'You are Pi.', sessionId: 'offline-output-budget',
    })
    assert.equal(body.max_output_tokens, expected)
    assert.equal(Object.hasOwn(body, 'max_output_tokens'), limit !== undefined)
    assert.equal(body.input.at(-1).type, 'compaction_trigger')
    assert.deepEqual(body.reasoning, normal.reasoning)
    assert.deepEqual({ normal, cached }, before)
  })
}
for (const reason of ['manual', 'threshold', 'overflow']) {
  test(`${reason} compaction raises a cached Astra 6.3 reply budget, not the next reply budget`, async t => {
    const h = harness(), calls = []
    h.ctx.model = { ...model, id: 'gpt-6.3-astra' }
    const normal = {
      model: h.ctx.model.id, max_output_tokens: 4096, reasoning: { effort: 'high' },
      input: [{ type: 'additional_tools', tools: [wireTool] }],
    }
    h.handlers.get('before_provider_request')({ payload: normal }, h.ctx)
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
      const body = JSON.parse(options.body)
      calls.push(body)
      if (body.max_output_tokens < 20000) return new Response(JSON.stringify({ error: {
        message: "'compaction_trigger' requires 'max_output_tokens' to be at least 20000 when specified.",
        param: 'max_output_tokens', type: 'invalid_request_error',
      } }), { status: 400 })
      return sse()
    })
    const result = await h.compact(undefined, reason)
    assert.ok(result.compaction, JSON.stringify(h.notices))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].max_output_tokens, 20000)
    assert.deepEqual(h.notices, [])
    const c = result.compaction
    h.ctx.sessionManager.appendCompaction(c.summary, c.firstKeptEntryId, c.tokensBefore, c.details, true, c.usage)
    const next = h.handlers.get('before_provider_request')({ payload: normal }, h.ctx)
    assert.equal(next.max_output_tokens, 4096)
    assert.equal(normal.max_output_tokens, 4096)
    assert.equal(next.input.filter(item => item.type === 'compaction').length, 1)
  })
}
test('existing compaction hooks win with zero duplicate remote requests; reload policy resets', async () => {
  const h = harness(),
    bundled = resolve('resources/codex-compaction/index.ts')
  const own = { resolvedPath: bundled, handlers: h.handlers }
  const other = {
    resolvedPath: '/test/user-plugin.ts',
    handlers: new Map([
      ['session_before_compact', [() => {}]],
      ['before_provider_request', [() => {}]],
    ]),
  }
  const override = compactionPolicyOverride(bundled)
  override({ extensions: [own, other] })
  assert.deepEqual(globalThis[key], { externalCompaction: true, externalReplay: true })
  assert.equal(await h.compact(), undefined)
  override({ extensions: [own] })
  assert.deepEqual(globalThis[key], { externalCompaction: false, externalReplay: false })
})
test('unsupported or absent models keep native compaction with no Codex auth, requests or transforms', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Unexpected Codex network request') }
  try {
    for (const current of [
      undefined,
      { ...model, provider: 'deepseek', api: 'openai-completions' },
      { ...model, provider: 'openai', api: 'openai-responses' },
      { ...model, api: 'openai-responses' },
      { ...model, baseUrl: 'https://proxy.test/backend-api' },
    ]) {
      const h = harness()
      h.ctx.model = current
      h.ctx.modelRegistry.getApiKeyAndHeaders = async () => { throw new Error('Unexpected Codex auth lookup') }
      assert.equal(await h.compact(), undefined)
      assert.equal(h.handlers.get('context')({ messages: [{ role: 'compactionSummary' }] }, h.ctx), undefined)
      assert.equal(h.handlers.get('before_provider_request')({ payload: { messages: [] } }, h.ctx), undefined)
      const headers = {}
      h.handlers.get('before_provider_headers')({ headers }, h.ctx)
      assert.deepEqual(headers, {})
      assert.equal(h.aborted, false)
      assert.deepEqual(h.statuses, [])
      assert.deepEqual(h.notices, [])
    }
  } finally {
    globalThis.fetch = original
  }
})
test('abort and HTTP redirects do not retry or silently fall back to Pi summary', async () => {
  const h = harness(),
    original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return new Response('', { status: 302, headers: { location: 'https://evil.test' } })
  }
  try {
    assert.deepEqual(await h.compact(), { cancel: true })
    assert.equal(calls, 1)
    assert.match(h.notices.at(-1).message, /HTTP 302/)
    const abort = new AbortController()
    abort.abort()
    assert.deepEqual(await h.compact(abort.signal), { cancel: true })
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = original
  }
})
test('retry hints distinguish missing milliseconds from a real zero', () => {
  assert.equal(helper.parseRetryDelay(new Response()), undefined)
  assert.equal(helper.parseRetryDelay(new Response(null, { headers: { 'retry-after': '2' } })), 2000)
  assert.equal(
    helper.parseRetryDelay(new Response(null, { headers: { 'retry-after-ms': '0', 'retry-after': '2' } })),
    0,
  )
  assert.equal(
    helper.parseRetryDelay(
      new Response(null, { headers: { 'retry-after-ms': 'invalid', 'retry-after': '3' } }),
    ),
    3000,
  )
})
const frame = (event) => `data: ${JSON.stringify(event)}\n\n`
const checkpointEvent = {
  type: 'response.output_item.done',
  item: { type: 'compaction', encrypted_content: 'offline-checkpoint' },
}
const completedEvent = { type: 'response.completed', response: { usage: { output_tokens: 40 } } }
const pending = Symbol('still pending')
async function within(promise) {
  let timer
  try {
    return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(pending), 200) })])
  } finally {
    clearTimeout(timer)
  }
}
const flush = () => new Promise(resolve => setImmediate(resolve))
function fakeDeadline(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const durations = []
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    durations.push(milliseconds)
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('Deadline exceeded', 'TimeoutError')), milliseconds)
    return controller.signal
  })
  return durations
}
function remote(fetchImpl, signal) {
  return helper.callRemoteCompaction({
    url: 'https://chatgpt.com/backend-api/codex/responses', headers: new Headers(), body: {}, model,
    fetchImpl, signal,
  })
}

for (const type of ['response.completed', 'response.done']) {
  test(`${type} finishes without waiting for EOF or asynchronous stream cleanup`, async () => {
    let controller, cancelled = 0
    const body = new ReadableStream({
      start(value) {
        controller = value
        value.enqueue(new TextEncoder().encode(frame(checkpointEvent) + frame({ ...completedEvent, type })))
        // Deliberately no close: an SSE connection can outlive the logical response.
      },
      cancel() { cancelled++; return new Promise(() => {}) },
    })
    const operation = remote(async () => new Response(body))
    try {
      const result = await within(operation)
      assert.notEqual(result, pending, 'A terminal SSE event must not wait for connection close')
      assert.deepEqual(result.compactionItem, checkpointEvent.item)
      assert.equal(result.usage.output, 40)
      assert.equal(cancelled, 1)
      assert.equal(body.locked, false)
    } finally {
      if (!cancelled) controller.close()
    }
  })
}

test('HTTP error cleanup cannot mask the refusal by waiting for connection close', async () => {
  let cancelled = 0
  const body = new ReadableStream({ cancel() { cancelled++; return new Promise(() => {}) } })
  const result = await within(remote(async () => new Response(body, { status: 401 })).catch(error => error))
  assert.notEqual(result, pending)
  assert.match(result.message, /HTTP 401/)
  assert.equal(cancelled, 1)
})

test('ignores post-terminal bytes, even in the same network chunk', async () => {
  let calls = 0
  const result = await remote(async () => {
    calls++
    return new Response(frame(checkpointEvent) + frame(completedEvent) + 'data: not JSON\n\n')
  })
  assert.equal(calls, 1)
  assert.deepEqual(result.compactionItem, checkpointEvent.item)
})

for (const reason of ['manual', 'threshold', 'overflow']) {
  test(`${reason} compaction accepts a result at 145 seconds within one 300-second budget`, async t => {
    const durations = fakeDeadline(t), h = harness()
    let calls = 0
    t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
      calls++
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
          setTimeout(() => {
            if (signal.aborted) return
            controller.enqueue(new TextEncoder().encode(frame(checkpointEvent) + frame(completedEvent)))
            controller.close()
          }, 145_000)
        },
      }))
    })
    const operation = h.compact(undefined, reason)
    await flush()
    t.mock.timers.tick(145_000)
    const result = await operation
    assert.deepEqual(durations, [300_000])
    assert.ok(result.compaction, JSON.stringify(h.notices))
    assert.equal(calls, 1)
    assert.deepEqual(h.notices, [])
  })
}

test('user cancellation interrupts an idle response body without retrying', async () => {
  const abort = new AbortController()
  let controller, calls = 0, cancelled = 0
  const body = new ReadableStream({ start(value) { controller = value }, cancel() { cancelled++ } })
  const operation = remote(async () => { calls++; return new Response(body) }, abort.signal)
  const rejected = operation.then(() => 'unexpected success', error => error)
  await flush()
  const reason = new Error('User stopped compaction')
  abort.abort(reason)
  try {
    assert.equal(await within(rejected), reason)
    assert.equal(calls, 1)
    assert.equal(cancelled, 1)
    assert.equal(body.locked, false)
  } finally {
    if (!cancelled) controller.close()
  }
})

test('the 300-second limit bounds the whole operation, including retries and an idle body', async t => {
  const durations = fakeDeadline(t)
  let calls = 0, cancelled = 0, settled = false
  const signals = []
  const operation = remote(async (_url, { signal }) => {
    signals.push(signal)
    calls++
    if (calls < 3) return new Response(null, { status: 503, headers: { 'retry-after-ms': '1000' } })
    return new Response(new ReadableStream({ cancel() { cancelled++ } }))
  })
  const rejected = operation.catch(error => { settled = true; return error })
  await flush()
  for (let retry = 0; retry < 2; retry++) {
    t.mock.timers.tick(1000)
    await flush()
  }
  assert.equal(calls, 3)
  assert.ok(signals.every(signal => signal === signals[0]))
  t.mock.timers.tick(297_999)
  await flush()
  assert.equal(settled, false)
  t.mock.timers.tick(1)
  assert.equal((await rejected).name, 'TimeoutError')
  assert.deepEqual(durations, [300_000])
  assert.equal(calls, 3)
  assert.equal(cancelled, 1)
})

test('cancelling a retry wait sends no additional request', async t => {
  fakeDeadline(t)
  const abort = new AbortController()
  let calls = 0
  const operation = remote(async () => {
    calls++
    return new Response(null, { status: 429, headers: { 'retry-after': '30' } })
  }, abort.signal)
  const rejected = operation.catch(error => error)
  await flush()
  abort.abort()
  assert.equal((await rejected).name, 'AbortError')
  t.mock.timers.tick(30_000)
  assert.equal(calls, 1)
})

test('fragmented UTF-8 and CRLF frames preserve the encrypted item and final usage', async () => {
  const item = { ...checkpointEvent.item, encrypted_content: '离线🧪checkpoint' }
  const bytes = new TextEncoder().encode((
    ': keepalive\n\n' + frame({ ...checkpointEvent, item }) + frame(completedEvent)
  ).replaceAll('\n', '\r\n'))
  let index = 0
  const result = await remote(async () => new Response(new ReadableStream({
    pull(controller) {
      if (index < bytes.length) controller.enqueue(bytes.slice(index, ++index))
      else controller.close()
    },
  })))
  assert.deepEqual(result.compactionItem, item)
  assert.equal(result.usage.output, 40)
})

test('EOF can terminate the final SSE frame but never substitutes for a completion event', async t => {
  fakeDeadline(t)
  const valid = await remote(async () => new Response(frame(checkpointEvent) + frame(completedEvent).trimEnd()))
  assert.deepEqual(valid.compactionItem, checkpointEvent.item)
  let calls = 0
  const operation = remote(async () => { calls++; return new Response(frame(checkpointEvent)) })
  const rejected = operation.catch(error => error)
  await flush()
  for (const ms of [1000, 2000]) { t.mock.timers.tick(ms); await flush() }
  assert.match((await rejected).message, /closed before response.completed/)
  assert.equal(calls, 3)
})

for (const [wire, message] of [
  [frame(completedEvent), /0 compaction items/],
  [frame(checkpointEvent).repeat(2) + frame(completedEvent), /2 compaction items/],
  [frame({ ...checkpointEvent, item: { type: 'compaction' } }) + frame(completedEvent), /without encrypted_content/],
  [frame({ type: 'response.failed' }), /response.failed/],
  [frame({ type: 'error', message: 'Offline remote refusal' }), /Offline remote refusal/],
  ['data: not JSON\n\n', /malformed/],
]) {
  test(`invalid streams still fail closed without retrying: ${message}`, async () => {
    let calls = 0
    await assert.rejects(remote(async () => { calls++; return new Response(wire) }), message)
    assert.equal(calls, 1)
  })
}

test('bounded stream and malformed checkpoint fail closed', async () => {
  await assert.rejects(
    helper.callRemoteCompaction({
      url: 'https://chatgpt.com/backend-api/codex/responses',
      headers: new Headers(),
      body: {},
      model,
      fetchImpl: async () => new Response('x'.repeat(16 * 1024 * 1024 + 1)),
    }),
    /exceeds/,
  )
  const h = harness()
  h.ctx.sessionManager.appendCompaction(
    'marker',
    h.ctx.sessionManager.getBranch()[0].id,
    100,
    { kind: helper.NATIVE_COMPACTION_KIND, version: 1, replacementHistory: [] },
    true,
  )
  assert.deepEqual(await h.compact(), { cancel: true })
  assert.match(h.notices.at(-1).message, /Invalid OpenAI Codex/)
})
test('upstream tools-compat behavior preserves grammar and removes stale synthetic tool loads', () => {
  const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
  const grammar = {
    type: 'custom',
    name: 'edit',
    format: { type: 'grammar', syntax: 'lark', definition: 'start: "x"' },
  }
  const input = [
    checkpoint,
    { type: 'tool_search_call', call_id: 'pi_tool_load_old' },
    { type: 'function_call', name: 'read', call_id: 'actual' },
  ]
  const result = helper.preserveAdditionalTools(
    { input: [{ type: 'additional_tools', tools: [grammar, wireTool] }] },
    input,
    ['edit'],
  )
  assert.deepEqual(result, [
    checkpoint,
    input[2],
    { type: 'additional_tools', role: 'developer', tools: [grammar] },
  ])
})
