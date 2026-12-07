import { expect, it } from 'vitest'
import { estimatedTokens, streamingRate, TokenSpeedTracker } from './token-speed'

it('uses Pi chars/4 additively without rounding every tiny delta', () => {
  expect(estimatedTokens('abcd')).toBe(1)
  expect(estimatedTokens('中文日本語한글')).toBe(7 / 4)
  expect(estimatedTokens('𠀀')).toBe(0.5)
  expect(estimatedTokens('abcd中文')).toBe(1.5)
  expect(estimatedTokens('ab') + estimatedTokens('cd中')).toBe(estimatedTokens('abcd中'))
})
it('waits for a measurable stream, smooths over a short window and hides a stalled readout', () => {
  const tracker = new TokenSpeedTracker()
  tracker.add('abcd', 0)
  expect(streamingRate(tracker.snapshot(), 500)).toBeUndefined()
  tracker.add('x'.repeat(40), 500)
  expect(streamingRate(tracker.snapshot(), 500)).toBe(20)
  tracker.add('x'.repeat(40), 1000)
  expect(streamingRate(tracker.snapshot(), 1000)).toBe(20)
  expect(streamingRate(tracker.snapshot(), 1500)).toBeCloseTo(13.3333)
  expect(streamingRate(tracker.snapshot(), 3000)).toBeUndefined()
  tracker.add('abcd', 4000)
  expect(tracker.snapshot()?.started).toBe(4000)
  expect(streamingRate(tracker.snapshot(), 4000)).toBeUndefined()
  tracker.reset()
  expect(tracker.snapshot()).toBeUndefined()
})
it('does not turn a same-instant buffered burst into a decode rate', () => {
  const tracker = new TokenSpeedTracker()
  tracker.add('abcd', 0); tracker.add('x'.repeat(4000), 0)
  expect(streamingRate(tracker.snapshot(), 500)).toBeUndefined()
})
it('allows measurable short bursts without waiting half a second and never renders a rounded zero', () => {
  const tracker = new TokenSpeedTracker()
  tracker.add('abcd', 0); tracker.add('x'.repeat(40), 150)
  expect(streamingRate(tracker.snapshot(), 150)).toBeCloseTo(10 / 0.15)
  expect(streamingRate({ started: 0, last: 10000, total: 1.01, samples: [{at:0,total:1}] }, 10000)).toBeUndefined()
})
it('uses native arrival endpoints for folded deltas rather than IPC replay time', () => {
  const tracker = new TokenSpeedTracker()
  tracker.add('x'.repeat(40), 1000, 1500)
  expect(streamingRate(tracker.snapshot(), 1500)).toBe(20)
  expect(streamingRate(tracker.snapshot(), 7000)).toBeUndefined()
})
it('bounds samples during high-frequency output and returns detached snapshots', () => {
  const tracker = new TokenSpeedTracker()
  for (let i = 0; i < 20000; i++) tracker.add('abcd', i * 10)
  const view = tracker.snapshot()!
  expect(view.samples.length).toBeLessThanOrEqual(8)
  const oldTotal = view.total
  tracker.add('中文', 200000)
  expect(view.total).toBe(oldTotal)
  expect(streamingRate(tracker.snapshot(), 200000)).toBeGreaterThan(0)
})
