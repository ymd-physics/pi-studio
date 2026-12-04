import { expect, it } from 'vitest'
import { sessionDisplayStatus, subagentActivity } from '../../../packages/shared/session-activity'
import type { SubagentCard, SubagentStatus } from '../../../packages/shared/subagents'

const status = (...states: SubagentCard['state'][]): SubagentStatus => ({ availability: 'available', updatedAt: 0, agents: states.map((state, i) => ({ id: String(i), name: String(i), state })) })
it('counts unresolved children, not visible terminal cards, and preserves uncertainty', () => {
  expect(subagentActivity(status('running', 'queued', 'waiting', 'paused', 'unknown', 'complete', 'failed', 'stopped'))).toEqual({ count: 5, stale: false })
  expect(subagentActivity(status('complete', 'failed', 'stopped'))).toBeUndefined()
  expect(subagentActivity({ ...status('queued'), error: 'offline' })).toEqual({ count: 1, stale: true })
  expect(subagentActivity({ ...status(), omitted: 100 })).toBeUndefined() // Do not invent unreported activity.
  expect(subagentActivity(undefined)).toBeUndefined()
})
it('keeps permissions and parent execution above child activity, and gates closed sessions first', () => {
  const children = { count: 3, stale: false }
  expect(sessionDisplayStatus('active', false, children)).toBe('subagents')
  expect(sessionDisplayStatus('active', false, { ...children, stale: true })).toBe('subagents')
  expect(sessionDisplayStatus('working', false, children)).toBe('working')
  expect(sessionDisplayStatus('working', true, children)).toBe('waiting')
  expect(sessionDisplayStatus('inactive', true, children)).toBe('inactive')
  expect(sessionDisplayStatus('active', false)).toBe('active')
})
