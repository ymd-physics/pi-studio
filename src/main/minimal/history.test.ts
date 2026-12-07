import { describe, expect, it } from 'vitest'
import type { Message } from '../../../packages/shared/desktop'
import { applyMessageEvent } from '../../renderer/src/minimal/transcript'
// @ts-expect-error Packaged ESM resource is deliberately not compiled by TypeScript.
import { createHistoryReader } from '../../../resources/desktop-history.mjs'

const message = (i: number) => ({ role: 'user', timestamp: i, content: [{ type: 'text', text: `message ${i}` }] })

describe('bounded native history', () => {
  it('opens a 40 MiB image history with bounded pages, without changing native messages', () => {
    const messages = Array.from({ length: 120 }, (_, i) => ({ ...message(i), content: [
      { type: 'text', text: `message ${i}` }, { type: 'image', mimeType: 'image/png', data: 'a'.repeat(350_000) },
    ] }))
    const reader = createHistoryReader(() => messages)
    let page = reader.page(), count = page.messages.length
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(512 * 1024)
    expect(page.firstUserText).toBe('message 0')
    const ref = page.messages.at(-1).content[1].desktopImage.ref
    expect(page.messages.at(-1).content[1].data).toBeUndefined()
    expect(reader.image({ generation: page.generation, ref, offset: 0 }).data).toHaveLength(64 * 1024)
    while (page.start > 0) {
      const end = page.start
      page = reader.page({ generation: page.generation, before: end })
      expect(page.end).toBe(end)
      count += page.messages.length
    }
    expect(count).toBe(messages.length)
    expect(messages[119].content[1].data).toHaveLength(350_000)
    expect(messages[119]).not.toHaveProperty('desktopId')
  })
  it('keeps cursors stable on append and rejects them after compaction/replacement', () => {
    let messages = Array.from({ length: 70 }, (_, i) => message(i))
    const reader = createHistoryReader(() => messages)
    const first = reader.page()
    messages = [...messages, message(70)]
    expect(reader.page().generation).toBe(first.generation)
    expect(reader.page({ generation: first.generation, before: first.start }).end).toBe(first.start)
    messages = messages.slice(20)
    expect(() => reader.page({ generation: first.generation, before: first.start })).toThrow(/changed/)
  })
  it('preserves cursors when native projection rebuilds equivalent custom, summary and context-edited messages', () => {
    let messages: Message[] = [
      { role: 'compactionSummary', timestamp: 1, summary: 'Kept context', tokensBefore: 1000 },
      { role: 'custom', timestamp: 2, customType: 'test', display: true, content: 'Saved custom message' },
      ...Array.from({ length: 80 }, (_, i) => message(i + 3)),
    ]
    const reader = createHistoryReader(() => messages)
    const first = reader.page()
    messages = structuredClone(messages)
    expect(reader.page({ generation: first.generation, before: first.start }).generation).toBe(first.generation)
    messages = [...structuredClone(messages), message(84)]
    expect(reader.search({ generation: first.generation, query: 'message 3' }).index).toBeGreaterThanOrEqual(0)
    messages = messages.map((m, i) => i === 2 ? { ...m, content: 'Actual context edit' } : m)
    expect(() => reader.page({ generation: first.generation })).toThrow(/changed/)
  })
  it('keeps cursors and image refs when a streamed custom message receives its persistence timestamp', () => {
    const custom = { role: 'custom', timestamp: 1000, customType: 'notice', display: true, details: undefined,
      content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }] }
    let messages: any[] = [...Array.from({ length: 80 }, (_, i) => message(i)), custom]
    const reader = createHistoryReader(() => messages)
    const first = reader.page()
    const image = first.messages.at(-1).content[0].desktopImage
    // Native message_end exposes the original object, then persists it. A later
    // boundary rebuild assigns the entry timestamp, not the original event time.
    messages = [...messages.slice(0, -1), { ...custom, timestamp: 1040 }]
    expect(reader.page({ generation: first.generation, before: first.start }).end).toBe(first.start)
    expect(reader.image(image).data).toBe('AAAA')
    expect(custom.timestamp).toBe(1000)
    messages = [...messages.slice(0, -1), { ...custom, timestamp: 1040, content: [{ type: 'text', text: 'Actually edited' }] }]
    expect(() => reader.page({ generation: first.generation })).toThrow(/changed/)
  })
  it.each([
    { customType: 'other' },
    { display: false },
    { details: { requestId: 'different' } },
    { content: [{ type: 'image', mimeType: 'image/png', data: 'BBBB' }] },
  ])('still rejects changed custom payloads/identity: %j', change => {
    let messages: any[] = [{ role: 'custom', timestamp: 1, customType: 'notice', display: true,
      details: { requestId: 'original' }, content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }] }]
    const reader = createHistoryReader(() => messages), first = reader.page()
    messages = [{ ...messages[0], timestamp: 2, ...change }]
    expect(() => reader.page({ generation: first.generation })).toThrow(/changed/)
  })
  it('does not ignore timestamps on ordinary messages', () => {
    let messages = [message(1)]
    const reader = createHistoryReader(() => messages), first = reader.page()
    messages = [{ ...messages[0], timestamp: 2 }]
    expect(() => reader.page({ generation: first.generation })).toThrow(/changed/)
  })
  it('continues a bounded details stream after an equivalent native projection refresh', () => {
    let messages = [{ role: 'custom', timestamp: 1, customType: 'large', content: 'x'.repeat(150000) }]
    const reader = createHistoryReader(() => messages)
    const page = reader.page(), first = reader.content({ generation: page.generation, index: 0 })
    expect(first.cursor).toBeTruthy()
    messages = structuredClone(messages).map(message => ({ ...message, timestamp: 2 }))
    expect(reader.content({ generation: page.generation, index: 0, cursor: first.cursor }).text).toHaveLength(65536)
  })
  it('exposes images only once the native message is readable, not with empty or speculative references', () => {
    const messages: any[] = [message(0)]
    const reader = createHistoryReader(() => messages)
    const native = { role: 'toolResult', timestamp: 1, toolCallId: 'read', content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }] }
    const started = reader.event({ type: 'message_start', message: native }).message
    expect(started.desktopIndex).toBeUndefined()
    expect(started.content[0].desktopImage).toBeUndefined()
    const ended = reader.event({ type: 'tool_execution_end', toolCallId: 'read', result: { content: native.content } })
    expect(ended.result.content[0].desktopImage).toBeUndefined()
    // Agent-core appends finalized state before publishing message_end.
    messages.push(native)
    const finalized = reader.event({ type: 'message_end', message: native }).message
    expect(finalized.desktopIndex).toBe(1)
    const image = finalized.content[0].desktopImage
    expect(reader.image(image).data).toBe('AAAA')
    expect(reader.page().messages[1].content[0].desktopImage).toEqual(image)
  })
  it('resolves finalized direct custom events to their canonical projection despite persistence timestamps', () => {
    const native = { role: 'custom', customType: 'image-notice', content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }], display: true, timestamp: 1 }
    const canonical = { ...native, timestamp: 2 }
    const reader = createHistoryReader(() => [canonical])
    const started = reader.event({ type: 'message_start', message: native }).message
    const ended = reader.event({ type: 'message_end', message: native }).message
    expect(ended.desktopIndex).toBe(0)
    // Preserve the native event pair's identity so the renderer replaces the
    // start rather than appending a second custom message with a new timestamp.
    expect(ended.timestamp).toBe(started.timestamp)
    const transcript = applyMessageEvent(applyMessageEvent([], { type: 'message_start', message: started }), { type: 'message_end', message: ended })
    expect(transcript).toHaveLength(1)
    expect(transcript[0]).toBe(ended)
    expect(reader.image(ended.content[0].desktopImage).data).toBe('AAAA')
    expect(native.timestamp).toBe(1)
  })
  it.each([
    ['ASCII', 'x'.repeat(40000)],
    ['UTF-8', '雪'.repeat(15000)],
    ['escaped controls', '\u0000'.repeat(8000)],
    ['surrogate pairs', '😀'.repeat(9000)],
  ])('keeps ordinary %s output that fits the message byte budget intact', (_label, text) => {
    const native = { role: 'toolResult', toolCallId: 'read', content: [{ type: 'text', text }] }
    const row = createHistoryReader(() => [native]).page().messages[0]
    expect(row.desktopDeferred).toBeUndefined()
    expect(row.content).toEqual(native.content)
    expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThanOrEqual(64 * 1024)
  })
  it('omits opaque native signatures without truncating visible content or flagging tool arguments', () => {
    const native = { role: 'assistant', content: [
      { type: 'thinking', thinking: 'Short reasoning', thinkingSignature: 's'.repeat(200000) },
      { type: 'text', text: 'Short reply', textSignature: 't'.repeat(200000) },
      { type: 'toolCall', id: 'call', name: 'read', arguments: { path: 'file', thinkingSignature: 'user data' } },
    ] }
    const reader = createHistoryReader(() => [native])
    const row = reader.page().messages[0]
    expect(row.desktopDeferred).toBeUndefined()
    expect(row.content).toEqual([
      { type: 'thinking', thinking: 'Short reasoning' },
      { type: 'text', text: 'Short reply' },
      native.content[2],
    ])
    expect(native.content[0].thinkingSignature).toHaveLength(200000)
    expect(reader.event({ type: 'message_end', message: native }).message.content).toEqual(row.content)
  })
  it('bounds pathological text/arguments and makes the original available in content chunks', () => {
    const huge = { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'write', arguments: { path: 'a', content: '雪\\\"'.repeat(500_000) } }] }
    const reader = createHistoryReader(() => [huge])
    const page = reader.page()
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(100_000)
    expect(page.messages[0].desktopDeferred).toBe(true)
    let cursor: string | undefined, text = ''
    do {
      const chunk = reader.content({ generation: page.generation, index: 0, cursor })
      expect(Buffer.byteLength(JSON.stringify(chunk))).toBeLessThan(512 * 1024)
      text += chunk.text
      cursor = chunk.cursor
    } while (cursor)
    expect(JSON.parse(text)).toEqual(huge)
  })
  it('searches outside the initial page and excludes image bytes', () => {
    const messages = Array.from({ length: 200 }, (_, i) => message(i))
    const reader = createHistoryReader(() => messages)
    const result = reader.search({ query: 'message 3', from: 199, direction: -1 })
    expect(result.index).toBe(39)
    expect(result.page.start).toBeLessThanOrEqual(39)
    expect(result.page.end).toBeGreaterThan(39)
  })
  it('bounds unusual nested image descriptors with a hard per-message wire check', () => {
    let value: any = { type: 'image', mimeType: 'image/png', data: 'aaaa' }
    for (let i = 0; i < 10; i++) value = { ['x'.repeat(200)]: value }
    const reader = createHistoryReader(() => [{ role: 'user', content: [{ type: 'text', text: 'test' }], details: Array(60).fill(value) }])
    const page = reader.page()
    expect(Buffer.byteLength(JSON.stringify(page.messages[0]))).toBeLessThanOrEqual(64 * 1024)
    expect(page.messages[0].desktopDeferred).toBe(true)
  })
  it('paginates tree summaries without copying raw archive images', () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'a'.repeat(1_000_000) }
    const entries = Array.from({ length: 240 }, (_, i) => ({ id: String(i), parentId: i ? String(i - 1) : undefined, type: 'message', message: { role: 'user', content: [image] } }))
    const reader = createHistoryReader(() => [], () => entries)
    const first = reader.tree()
    expect(first.tree).toHaveLength(96)
    expect(first.next).toBe(96)
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(32 * 1024)
    expect(reader.tree({ offset: first.next, generation: first.generation }).tree[0].entry.id).toBe('96')
  })
  it('resolves recorded supervisor requests outside the current page', () => {
    const messages: any[] = Array.from({ length: 200 }, (_, i) => message(i))
    messages[3] = { role: 'custom', customType: 'subagent_supervisor_request', details: { id: 'req', runId: 'run', childIndex: 0, agent: 'Reviewer', expectsReply: true }, content: 'Decision needed' }
    const reader = createHistoryReader(() => messages)
    expect(reader.requests({ agents: [{ id: 'foreground:run:0', name: 'Reviewer' }] })).toEqual({ 'foreground:run:0': 'req' })
    expect(reader.search({ requestId: 'req' }).index).toBe(3)
  })
  it('bounds live events and does not alter the agent event', () => {
    const native = { type: 'message_end', message: { role: 'user', content: [{ type: 'image', data: 'a'.repeat(40_000_000), mimeType: 'image/png' }] } }
    const reader = createHistoryReader(() => [native.message])
    const event = reader.event(native)
    expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThan(100_000)
    expect(event.message.content[0].desktopImage.ref).toBeTruthy()
    expect(native.message.content[0].data.length).toBe(40_000_000)
  })
})
