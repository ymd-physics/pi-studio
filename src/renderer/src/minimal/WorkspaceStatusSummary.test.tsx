// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { workspaceStatusCounts, WorkspaceStatusSummary } from './WorkspaceStatusSummary'
import type { RunningSession } from '../../../../packages/shared/desktop'

afterEach(cleanup)
const live = (handle: string, status: RunningSession['status'], pendingRequests = 0): RunningSession => ({ handle, workspace: '/test', path: `/test/${handle}`, status, pendingRequests })

it('counts live sessions exclusively, not requests, and keeps terminals separate', () => {
  expect(workspaceStatusCounts([
    live('idle', 'active'), live('run', 'working'), live('permission', 'working', 3),
    live('waiting-idle', 'active', 1), live('closed', 'inactive', 2),
  ], 4)).toEqual({ active: 1, working: 1, waiting: 2, terminal: 4 })
})

it('hides zero categories and exposes one readable summary without terminal state', () => {
  const view = render(<WorkspaceStatusSummary counts={{ active: 0, working: 0, waiting: 0, terminal: 0 }} />)
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<WorkspaceStatusSummary counts={{ active: 2, working: 1, waiting: 1, terminal: 3 }} />)
  expect(screen.getByRole('status').getAttribute('aria-label')).toBe('2 ready sessions · 1 running session · 1 session waiting for your response · 3 terminals')
  expect(view.container.querySelectorAll('.workspace-stat')).toHaveLength(4)
  expect(view.container.querySelector('.workspace-stat.is-terminal .terminal-progress-corner')).toBeNull()
  view.rerender(<WorkspaceStatusSummary counts={{ active: 0, working: 0, waiting: 0, terminal: 1 }} />)
  expect(view.container.querySelectorAll('.workspace-stat')).toHaveLength(1)
})
