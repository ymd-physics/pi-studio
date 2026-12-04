// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { workspaceStatusCounts, WorkspaceStatusSummary } from './WorkspaceStatusSummary'
import type { RunningSession } from '../../../../packages/shared/desktop'

afterEach(cleanup)
const live = (handle: string, status: RunningSession['status'], pendingRequests = 0): RunningSession => ({ handle, workspace: '/test', path: `/test/${handle}`, status, pendingRequests })
const empty = () => workspaceStatusCounts([], [])
it('counts live sessions exclusively and separates normal and busy terminals', () => {
  expect(workspaceStatusCounts([
    live('idle', 'active'), live('run', 'working'), live('permission', 'working', 3),
    live('waiting-idle', 'active', 1), live('closed', 'inactive', 2),
  ], [{ state: 'ready' }, { state: 'starting' }, { state: 'running' }, { state: 'exited' }])).toEqual({ active: 1, working: 1, subagents: 0, subagentsFresh: 0, waiting: 2, terminal: 3, terminalRunning: 1 })
})
it('respects parent priorities and freezes only an entirely stale child group', () => {
  const child = { ...live('children', 'active'), subagentActivity: { count: 5, stale: true } }
  const sessions = [child, { ...child, handle: 'fresh', subagentActivity: { count: 2, stale: false } }, { ...child, status: 'working' as const }, { ...child, pendingRequests: 3 }, { ...child, status: 'inactive' as const }]
  const counts = workspaceStatusCounts(sessions, [])
  expect(counts).toEqual({ active: 0, working: 1, subagents: 2, subagentsFresh: 1, waiting: 1, terminal: 0, terminalRunning: 0 })
  const view = render(<WorkspaceStatusSummary counts={counts} />)
  expect(view.container.querySelector('.is-subagents')?.getAttribute('data-count')).toBe('2')
  expect(view.container.querySelector('.subagent-activity-icon')?.getAttribute('data-stale')).toBe('false')
  view.rerender(<WorkspaceStatusSummary counts={workspaceStatusCounts([child], [])} />)
  expect(view.container.querySelector('.subagent-activity-icon')?.getAttribute('data-stale')).toBe('true')
  expect(screen.getByRole('status').getAttribute('aria-label')).toContain('Subagent status unavailable')
})
it('hides zero categories and uses the same busy-terminal corner as the expanded sidebar', () => {
  const view = render(<WorkspaceStatusSummary counts={empty()} />)
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<WorkspaceStatusSummary counts={{ ...empty(), active: 2, working: 1, waiting: 1, terminal: 3, terminalRunning: 2 }} />)
  expect(screen.getByRole('status').getAttribute('aria-label')).toBe('2 ready sessions · 1 running session · 1 session waiting for your response · 3 normal terminals · 2 busy terminals')
  expect(view.container.querySelectorAll('.workspace-stat')).toHaveLength(5)
  expect(view.container.querySelector('.is-terminal .terminal-progress-corner')).toBeNull()
  expect(view.container.querySelector('.is-terminalRunning .terminal-progress-corner')).not.toBeNull()
  view.rerender(<WorkspaceStatusSummary counts={{ ...empty(), terminal: 1 }} />)
  expect(view.container.querySelectorAll('.workspace-stat')).toHaveLength(1)
})
