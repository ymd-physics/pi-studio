import type { SessionStatus } from './desktop'
import type { SubagentStatus } from './subagents'

/** Display-only activity: never use this to gate parent input or report streaming. */
export interface SubagentActivity { count: number; stale: boolean }
export type SessionDisplayStatus = SessionStatus | 'waiting' | 'subagents'

export function subagentActivity(status: SubagentStatus | undefined): SubagentActivity | undefined {
  if (!status || status.availability !== 'available') return
  const count = status.agents.filter(agent => !['complete', 'failed', 'stopped'].includes(agent.state)).length
  return count ? { count, stale: !!status.error } : undefined
}

export function sessionDisplayStatus(status: SessionStatus, waiting: boolean, children?: SubagentActivity): SessionDisplayStatus {
  if (status === 'inactive') return 'inactive'
  if (waiting) return 'waiting'
  if (status === 'working') return 'working'
  return children?.count ? 'subagents' : 'active'
}
