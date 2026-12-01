import { LoaderCircle, MessageCircleMore } from 'lucide-react'
import type { RunningSession } from '../../../../packages/shared/desktop'
import { TerminalWindowIcon } from './TerminalStatusIcon'
import { useUiText } from './language'

export function workspaceStatusCounts(sessions: RunningSession[], terminals: number) {
  const counts = { active: 0, working: 0, waiting: 0, terminal: terminals }
  for (const session of sessions) {
    if (session.status === 'inactive') continue
    if (session.pendingRequests) counts.waiting++
    else counts[session.status]++
  }
  return counts
}

export function WorkspaceStatusSummary({ counts }: { counts: ReturnType<typeof workspaceStatusCounts> }) {
  const t = useUiText()
  const entries = [
    ['active', t(counts.active === 1 ? '{count} ready session' : '{count} ready sessions', { count: counts.active }), <i className="status-dot" />],
    ['working', t(counts.working === 1 ? '{count} running session' : '{count} running sessions', { count: counts.working }), <LoaderCircle size={11} className="spin" />],
    ['waiting', t(counts.waiting === 1 ? '{count} session waiting for your response' : '{count} sessions waiting for your response', { count: counts.waiting }), <MessageCircleMore size={12} />],
    ['terminal', t(counts.terminal === 1 ? '{count} terminal' : '{count} terminals', { count: counts.terminal }), <TerminalWindowIcon size={14} />],
  ] as const
  const visible = entries.filter(([status]) => counts[status] > 0)
  if (!visible.length) return null
  return <span className="workspace-status-summary" role="status" aria-label={visible.map(([, label]) => label).join(' · ')}>
    {visible.map(([status, label, icon]) => <span key={status} className={`workspace-stat is-${status}`} data-status={status} data-count={counts[status]} title={label}>
      <span aria-hidden="true">{icon}</span><span aria-hidden="true">{counts[status]}</span>
    </span>)}
  </span>
}
