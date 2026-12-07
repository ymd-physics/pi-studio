import { expect, it } from 'vitest'
import { ActivityTracker } from './activity'
import { estimatedTokens, streamingRate } from './token-speed'

function speedFixture() {
  let now = 0
  const tracker = new ActivityTracker(() => now)
  tracker.dispatch(); tracker.handle({ type: 'agent_start' }); tracker.handle({ type: 'turn_start' })
  tracker.handle({ type: 'message_start', message: { role: 'assistant', timestamp: 1, content: [] } })
  const delta = (at: number, text = 'x'.repeat(40), type = 'text_delta') => {
    now = at
    tracker.handle({ type: 'message_update', assistantMessageEvent: { type, contentIndex: 0, delta: text } })
  }
  return { tracker, delta }
}
it('estimates visible model output, never child progress, tool output or hidden-token usage', () => {
  const { tracker, delta } = speedFixture()
  delta(0); delta(500)
  expect(streamingRate(tracker.view().speed, 500)).toBe(20)
  const total = tracker.view().speed?.total
  tracker.handle({ type: 'tool_execution_update', toolCallId: 'child', partialResult: { content: [{ type: 'text', text: 'large child output'.repeat(1000) }] } })
  tracker.handle({ type: 'desktop_subagents_status', status: { agents: [{ state: 'running' }] } })
  expect(tracker.view().speed?.total).toBe(total)
  delta(1000, '中文中文中文', 'thinking_delta')
  expect(tracker.view().speed?.total).toBe(total! + estimatedTokens('中文中文中文'))
  tracker.handle({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 1 } })
  expect(tracker.view().speed?.total).toBe(total! + estimatedTokens('中文中文中文'))
  const args = 'tool arguments'.repeat(100)
  delta(1500, args, 'toolcall_delta')
  expect(tracker.view().speed?.total).toBe(total! + estimatedTokens('中文中文中文') + estimatedTokens(args))
})
it.each([
  { type: 'message_end', message: { role: 'assistant', content: [] } },
  { type: 'message_start', message: { role: 'assistant', timestamp: 2, content: [] } },
  { type: 'tool_execution_start', toolCallId: 'tool' },
  { type: 'extension_ui_request', method: 'confirm', id: 'permission' },
  { type: 'auto_retry_start' }, { type: 'auto_compaction_start' },
  { type: 'turn_end' }, { type: 'agent_settled' }, { type: 'desktop_error' },
])('clears the live rate at $type instead of leaking it into other phases', event => {
  const { tracker, delta } = speedFixture()
  delta(0); delta(500)
  expect(tracker.view().speed).toBeDefined()
  tracker.handle(event)
  expect(tracker.view().speed).toBeUndefined()
})
it('keeps folded native arrival time and clears estimates on navigation/reset', () => {
  const { tracker, delta } = speedFixture()
  delta(1000, '')
  const wall = Date.now()
  tracker.handle({ type: 'message_update', desktopFirstDelta: wall - 500, desktopLastDelta: wall,
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'x'.repeat(40) } })
  expect(streamingRate(tracker.view().speed, 1000)).toBe(20)
  expect(tracker.reset().speed).toBeUndefined()
})

it('normalizes delta-only RPC thinking, preserves contiguous groups and freezes at the next block', () => {
  let now = 0
  const tracker = new ActivityTracker(() => now)
  tracker.handle({ type: 'message_start', message: { role: 'assistant', timestamp: 1, content: [] } })
  tracker.handle({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 },
  })
  now = 3000
  tracker.handle({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Consider this' },
  })
  tracker.handle({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_end', contentIndex: 0, content: 'Consider this' },
  })
  expect(tracker.view().thoughts['assistant:1:thinking:0']).toEqual({ started: 0 })
  now = 5000
  tracker.handle({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 1 } })
  expect(tracker.view().thoughts['assistant:1:thinking:0']).toEqual({ started: 0, ended: 5000 })
  now = 8000
  tracker.handle({
    type: 'message_end',
    message: {
      role: 'assistant',
      timestamp: 1,
      content: [
        { type: 'thinking', thinking: 'Consider this' },
        { type: 'text', text: 'Done' },
      ],
    },
  })
  expect(tracker.view().thoughts['assistant:1:thinking:0'].ended).toBe(5000)
  tracker.reset()
  tracker.handle({
    type: 'message_end',
    message: { role: 'assistant', timestamp: 1, content: [{ type: 'thinking', thinking: 'Historical' }] },
  })
  expect(tracker.view().thoughts).toEqual({})
})
it('keeps the dispatch clock until settlement and calculates throughput including TTFT but excluding tools', () => {
  let now = 0
  const tracker = new ActivityTracker(() => now)
  tracker.dispatch()
  now = 500
  tracker.handle({ type: 'agent_start' })
  tracker.handle({ type: 'turn_start' })
  tracker.handle({ type: 'message_start', message: { role: 'assistant', timestamp: 1, content: [] } })
  now = 4500
  tracker.handle({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello' },
  })
  now = 5500
  tracker.handle({
    type: 'message_end',
    message: {
      role: 'assistant',
      timestamp: 1,
      content: [{ type: 'text', text: 'Hello' }],
      usage: { input: 100, output: 20, totalTokens: 120, cost: { total: 0.001 } },
    },
  })
  now = 15500 // 10s of tools must not dilute throughput
  tracker.handle({ type: 'turn_end' })
  tracker.handle({ type: 'agent_end' })
  tracker.handle({ type: 'auto_retry_start' })
  tracker.handle({ type: 'agent_start' })
  expect(tracker.view().active?.started).toBe(0)
  expect(tracker.view().completed).toEqual({})
  now = 16000
  const view = tracker.handle({ type: 'agent_settled' })
  expect(view.active).toBeUndefined()
  expect(view.completed['assistant:1']).toMatchObject({
    totalMs: 16000,
    generationMs: 5000,
    ttftMs: 4000,
    input: 100,
    output: 20,
  })
  expect(view.completed['assistant:1'].output! / (view.completed['assistant:1'].generationMs / 1000)).toBe(4)
})
it('uses only native usage for multi-turn totals and Pi TPS, never the live character estimate', () => {
  let now = 0
  const tracker = new ActivityTracker(() => now)
  tracker.dispatch(); tracker.handle({ type: 'agent_start' }); tracker.handle({ type: 'turn_start' })
  tracker.handle({ type: 'message_start', message: { role: 'assistant', timestamp: 1, content: [] } })
  now = 100
  tracker.handle({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'x'.repeat(40000) } })
  expect(tracker.view().speed?.total).toBe(10000)
  now = 1000
  tracker.handle({ type: 'message_end', message: { role: 'assistant', timestamp: 1, content: [], usage: { input: 30, output: 20, totalTokens: 50, cost: { total: 0.2 } } } })
  tracker.handle({ type: 'tool_execution_start', toolCallId: 'tool' })
  now = 11000 // ten seconds of tool execution are not model-generation time
  tracker.handle({ type: 'tool_execution_end', toolCallId: 'tool', result: { content: 'tool output'.repeat(1000) } })
  tracker.handle({ type: 'turn_end' }); tracker.handle({ type: 'turn_start' })
  tracker.handle({ type: 'message_start', message: { role: 'assistant', timestamp: 2, content: [] } })
  now = 12000
  tracker.handle({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Done' } })
  now = 14000
  tracker.handle({ type: 'message_end', message: { role: 'assistant', timestamp: 2, content: [], usage: { input: 50, output: 80, totalTokens: 130, cost: { total: 0.3 } } } })
  now = 15000
  const metrics = tracker.handle({ type: 'agent_settled' }).completed['assistant:2']
  expect(metrics).toMatchObject({ input: 80, output: 100, totalTokens: 180, cost: 0.5, generationMs: 4000, totalMs: 15000 })
  expect(metrics.output! / (metrics.generationMs / 1000)).toBe(25)
  expect(tracker.view().speed).toBeUndefined()
})
it('uses execution events before toolResult arrives and resolves interrupted calls without session writes', () => {
  const tracker = new ActivityTracker(() => 0)
  tracker.handle({
    type: 'message_start',
    message: {
      role: 'assistant',
      timestamp: 1,
      content: [
        { type: 'toolCall', id: 'a', name: 'bash' },
        { type: 'toolCall', id: 'b', name: 'read' },
      ],
    },
  })
  expect(tracker.view().tools.a.status).toBe('pending')
  tracker.handle({ type: 'tool_execution_start', toolCallId: 'a', args: { command: 'echo hello' } })
  tracker.handle({
    type: 'tool_execution_update',
    toolCallId: 'a',
    partialResult: { content: [{ type: 'text', text: 'partial' }] },
  })
  expect(tracker.view().tools.a).toMatchObject({ status: 'running', args: { command: 'echo hello' } })
  tracker.handle({
    type: 'tool_execution_end',
    toolCallId: 'a',
    isError: true,
    result: { content: [{ type: 'text', text: 'exit code 1' }] },
  })
  expect(tracker.view().tools.a.status).toBe('failed')
  tracker.handle({ type: 'agent_settled' })
  expect(tracker.view().tools.b.status).toBe('failed')
  expect(tracker.view().tools.a.result?.content).toEqual([{ type: 'text', text: 'exit code 1' }])
})
it('keeps distinct thinking clocks when assistant messages share a timestamp', () => {
  let now = 0
  const tracker = new ActivityTracker(() => now)
  const message = { role: 'assistant', timestamp: 1, content: [{ type: 'thinking', thinking: 'Reasoning' }] }
  tracker.handle({ type: 'message_start', message })
  now = 1000
  tracker.handle({ type: 'message_end', message })
  now = 2000
  tracker.handle({ type: 'message_start', message })
  now = 4000
  tracker.handle({ type: 'message_end', message })
  expect(tracker.view().thoughts['assistant:1:thinking:0']).toEqual({ started: 0, ended: 1000 })
  expect(tracker.view().thoughts['assistant:1#1:thinking:0']).toEqual({ started: 2000, ended: 4000 })
})
it('does not create telemetry for handled commands, and resets session-local observations', () => {
  const tracker = new ActivityTracker(() => 0)
  tracker.dispatch()
  expect(tracker.handled().active).toBeUndefined()
  expect(tracker.view().completed).toEqual({})
  tracker.handle({ type: 'tool_execution_start', toolCallId: 'a' })
  expect(tracker.reset()).toEqual({ thoughts: {}, tools: {}, completed: {} })
})
