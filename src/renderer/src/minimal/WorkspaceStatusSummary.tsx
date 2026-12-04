import { LoaderCircle, MessageCircleMore } from 'lucide-react'
import type { RunningSession } from '../../../../packages/shared/desktop'
import { TerminalStatusIcon } from './TerminalStatusIcon'
import type { TerminalInfo } from '../../../../packages/shared/terminal'
import { terminalDisplayStatus } from '../../../../packages/shared/bubble'
import { useUiText } from './language'
import { sessionDisplayStatus } from '../../../../packages/shared/session-activity'
import { SubagentActivityIcon } from './SubagentActivityIcon'

export function workspaceStatusCounts(sessions: RunningSession[], terminals: readonly Pick<TerminalInfo, 'state'>[]) {
  const counts = { active: 0, working: 0, subagents: 0, subagentsFresh: 0, waiting: 0, terminal: 0, terminalRunning: 0 }
  for (const terminal of terminals) counts[terminalDisplayStatus(terminal.state)]++
  for (const session of sessions) {
    const status = sessionDisplayStatus(session.status, !!session.pendingRequests, session.subagentActivity)
    if (status === 'inactive') continue
    counts[status]++
    if (status === 'subagents' && !session.subagentActivity?.stale) counts.subagentsFresh++
  }
  return counts
}

export function WorkspaceStatusSummary({ counts }: { counts: ReturnType<typeof workspaceStatusCounts> }) {
  const t = useUiText()
  const stale = counts.subagents > 0 && !counts.subagentsFresh
  const entries = [
    ['active', t(counts.active === 1 ? '{count} ready session' : '{count} ready sessions', { count: counts.active }), <i className="status-dot" />],
    ['working', t(counts.working === 1 ? '{count} running session' : '{count} running sessions', { count: counts.working }), <LoaderCircle size={11} className="spin" />],
    ['subagents', t(counts.subagents === 1 ? '{count} session with active subagents' : '{count} sessions with active subagents', { count: counts.subagents }) + (stale ? ` · ${t('Subagent status unavailable')}` : ''), <SubagentActivityIcon size={12} stale={stale} />],
    ['waiting', t(counts.waiting === 1 ? '{count} session waiting for your response' : '{count} sessions waiting for your response', { count: counts.waiting }), <MessageCircleMore size={12} />],
    ['terminal', t(counts.terminal === 1 ? '{count} normal terminal' : '{count} normal terminals', { count: counts.terminal }), <TerminalStatusIcon state="ready" size={14} />],
    ['terminalRunning', t(counts.terminalRunning === 1 ? '{count} busy terminal' : '{count} busy terminals', { count: counts.terminalRunning }), <TerminalStatusIcon state="running" size={14} />],
  ] as const
  const visible = entries.filter(([status]) => counts[status] > 0)
  if (!visible.length) return null
  return <span className="workspace-status-summary" role="status" aria-label={visible.map(([, label]) => label).join(' · ')}>
    {visible.map(([status, label, icon]) => <span key={status} className={`workspace-stat is-${status}`} data-status={status} data-count={counts[status]} title={label}>
      <span aria-hidden="true">{icon}</span><span aria-hidden="true">{counts[status]}</span>
    </span>)}
  </span>
}
