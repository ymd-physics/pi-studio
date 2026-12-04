import { LoaderCircle } from 'lucide-react'
import { useUiText } from './language'
import type { TerminalInfo } from '../../../../packages/shared/terminal'

export function TerminalWindowIcon({ size = 16 }: { size?: number }) {
  return <svg className="terminal-window-icon" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="3" width="16" height="14" rx="2" fill="var(--terminal-face)" />
    <path d="m5.5 7 3 3-3 3m5 0h4" />
  </svg>
}

export function TerminalStatusIcon({ state, size = 16 }: { state: TerminalInfo['state']; size?: number }) {
  const t = useUiText()
  return <span className="terminal-status-icon" style={{ width: size, height: size }} data-state={state} role="img" aria-label={t('Terminal {name}', { name: t(state) })}>
    <TerminalWindowIcon size={size} />
    {state === 'running' && <span className="terminal-progress-corner" aria-hidden="true"><LoaderCircle size={8} strokeWidth={2.2} /></span>}
  </span>
}
