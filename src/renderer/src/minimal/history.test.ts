import { describe, expect, it } from 'vitest'
import { boundLiveMessages, mergeHistory, messageBytes, reconcileHistorySnapshot } from './history'
import { HISTORY_CACHE_BYTES, HISTORY_CACHE_COUNT, type HistoryPage } from '../../../../packages/shared/history'

const page = (start: number, end: number, text = 'message'): HistoryPage => ({
  generation: 'g', start, end, total: 1000,
  messages: Array.from({ length: end - start }, (_, i) => ({ role: 'user', desktopId: `g:${start + i}`, desktopIndex: start + i, content: text })),
})
describe('bounded history windows', () => {
  it('preserves a contiguous range when old/new ends are evicted', () => {
    let window = page(952, 1000)
    for (let end = 952; end > 0;) {
      const start = Math.max(0, end - 48)
      window = mergeHistory(window, page(start, end), 'older')
      expect(window.messages.length).toBeLessThanOrEqual(HISTORY_CACHE_COUNT)
      expect(window.messages.map(m => m.desktopIndex)).toEqual(Array.from({ length: window.end - window.start }, (_, i) => window.start + i))
      end = start
    }
    expect(window.start).toBe(0)
    window = mergeHistory(window, page(window.end, window.end + 48), 'newer')
    expect(window.start).toBe(48)
  })
  it('bounds UTF-8 bytes as well as the number of resident messages', () => {
    const window = mergeHistory(page(48, 96, '雪'.repeat(16000)), page(0, 48, '雪'.repeat(16000)), 'older')
    expect(window.messages.reduce((n, message) => n + messageBytes(message), 0)).toBeLessThanOrEqual(HISTORY_CACHE_BYTES)
    expect(window.start).toBe(0)
    expect(window.end).toBeLessThan(96)
  })
  it('discards incompatible generations rather than merging a gap or duplicate range', () => {
    const next = { ...page(0, 48), generation: 'new' }
    expect(mergeHistory(page(48, 96), next, 'older')).toBe(next)
    const gap = page(0, 20)
    expect(mergeHistory(page(48, 96), gap, 'older')).toBe(gap)
  })
  it('keeps newer same-context finals/deltas without duplicating finalized drafts or retaining old generations', () => {
    const snapshot = page(20, 22)
    snapshot.messages[1] = { role: 'assistant', timestamp: 2, desktopId: 'g:21', desktopIndex: 21, content: 'Finalized' }
    const result = reconcileHistorySnapshot(snapshot, [
      { role: 'user', desktopId: 'old:100', desktopIndex: 100, content: 'Wrong context' },
      { role: 'assistant', timestamp: 2, desktopId: 'g:-1', content: 'Earlier partial' },
      { role: 'toolResult', timestamp: 3, desktopId: 'g:22', desktopIndex: 22, toolCallId: 'tool', content: 'New final' },
      { role: 'assistant', timestamp: 4, desktopId: 'g:-1', content: 'Latest deltas' },
    ])
    expect(result.map(m => m.content)).toEqual(['message', 'Finalized', 'New final', 'Latest deltas'])
    expect(result.filter(m => m.desktopIndex !== undefined).map(m => m.desktopIndex)).toEqual([20, 21, 22])
  })
  it('marks truncated live tool arguments so they cannot be presented as complete writes', () => {
    const [preview] = boundLiveMessages([{ role: 'assistant', content: [{ type: 'toolCall', id: 'a', name: 'write', arguments: { path: 'large.txt', content: 'x'.repeat(300000) } }] }])
    expect(preview.desktopDeferred).toBe(true)
    expect(Array.isArray(preview.content) && preview.content[0].desktopDeferred).toBe(true)
    expect(messageBytes(preview)).toBeLessThan(20000)
  })
  it('bounds the live tail and explicitly marks cumulative oversized text previews', () => {
    const messages = page(0, 1000).messages
    expect(boundLiveMessages(messages)).toHaveLength(HISTORY_CACHE_COUNT)
    const [preview] = boundLiveMessages([{ role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(300000) }] }])
    expect(preview.desktopDeferred).toBe(true)
    expect(messageBytes(preview)).toBeLessThan(20000)
  })
})
