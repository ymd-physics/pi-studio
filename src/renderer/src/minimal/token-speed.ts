/** Pi's chars/4 heuristic, accumulated on new deltas only. Do not round each
 * chunk: that would inflate token counts when providers send tiny fragments.
 * Final/billing usage remains the provider's message_end usage. */
export function estimatedTokens(delta: string) { return delta.length / 4 }
export interface StreamingSpeed {
  started: number
  last: number
  total: number
  samples: { at: number; total: number }[]
}
const windowMs = 3000
export const speedIdleMs = 2000

export class TokenSpeedTracker {
  private value?: StreamingSpeed
  reset() { this.value = undefined }
  add(delta: string, first: number, last = first) {
    if (!delta) return
    const tokens = estimatedTokens(delta)
    if (!this.value || first - this.value.last >= speedIdleMs) {
      // A single arrival provides no duration: use it as a baseline. A folded
      // native burst has real first/last arrival times and can be measured.
      this.value = { started: first, last, total: 0, samples: [{ at: first, total: last > first ? 0 : tokens }] }
    }
    const value = this.value
    value.total += tokens; value.last = last
    if (last - value.samples.at(-1)!.at >= 500) value.samples.push({ at: last, total: value.total })
    while (value.samples.length > 1 && value.samples[1].at <= last - windowMs) value.samples.shift()
  }
  snapshot(): StreamingSpeed | undefined {
    return this.value && { ...this.value, samples: this.value.samples.map(sample => ({ ...sample })) }
  }
}
export function streamingRate(speed: StreamingSpeed | undefined, now: number) {
  if (!speed || speed.last <= speed.started || now < speed.last || now - speed.last >= speedIdleMs) return
  const base = speed.samples.findLast(sample => sample.at <= now - windowMs) ?? speed.samples[0]
  const ms = now - base.at, tokens = speed.total - base.total
  if (ms < 100 || tokens <= 0) return
  const rate = tokens * 1000 / ms
  return rate >= 0.05 ? rate : undefined
}
