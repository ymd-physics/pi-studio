import { useUiText } from './language'
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HistoryWindow } from '../../../../packages/shared/history'
import { useHistory } from './useHistory'
import { DeferredMessage } from './DeferredMessage'
import './history.css'
import {
  ArrowDown,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Search,
  X,
  Layers,
  Check,
  CircleAlert,
  Circle,
  LoaderCircle,
  Brain,
  Clock3,
} from 'lucide-react'
import type { Message } from '../../../../packages/shared/desktop'
import { Markdown } from './Markdown'
import { ToolChanges } from './ToolChanges'
import { WebBackgroundNotice, WebToolResult } from './WebAccess'
import { SubagentNotice } from './SubagentNotice'
import { subagentNotice, supervisorRequest, type SupervisorRequest } from './subagent-notices'
import { backgroundNotice, isWebTool } from './web-access'
import { countGroupDiff } from './tool-diff'
import { countContentLines } from './toolChangePreview'
import { CompactionNotice } from './CompactionNotice'
import {
  ImageLightbox,
  ToolImageGrid,
  UserAttachments,
  type LightboxImage,
} from './ImageSurfaces'
import { toolResultImages, userMessageView } from './attachments'
import { stripAnsi } from '../../../../packages/shared/ansi'
import { messageText } from './transcript'
import { emptyActivity, elapsed, type Activity, type RunMetrics } from './activity'
import {
  projectTranscript,
  toolState,
  toolSummary,
  failureLabel,
  groupStatistics,
  type ThoughtRow,
  type ToolRow,
  type ProcessRow,
} from './presentation'

const Document = memo(Markdown)
const noActivity = emptyActivity()
const ActiveSurface = createContext(true)
// Stable native keys preserve expansion when streaming thinking moves into a new group.
const Disclosures = createContext<{ expanded: Record<string, boolean>; toggle: (key: string) => void }>({
  expanded: {},
  toggle: () => {},
})
function useDisclosure(key: string): [boolean, () => void] {
  const { expanded, toggle } = useContext(Disclosures)
  return [!!expanded[key], () => toggle(key)]
}
function ExecutionScript({ text, rowKey, reveal }: { text: string; rowKey: string; reveal: boolean }) {
  const t = useUiText()
  const [expanded, toggle] = useDisclosure(`execution:${rowKey}`)
  const open = expanded || reveal
  return <div className="process-row execution-script">
    <button className="process-toggle" aria-expanded={open} onClick={toggle}>
      <ChevronRight size={14} className={open ? 'disclosure-open' : ''} />
      <span>{t('Workflow script')}</span>
    </button>
    {open && <div className="process-content"><Document text={text} /></div>}
  </div>
}
function useClock(active: boolean) {
  const foreground = useContext(ActiveSurface)
  active = active && foreground
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!active) return
    setNow(performance.now())
    const timer = setInterval(() => setNow(performance.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}
function Thinking({
  row,
  activity,
  groupOpen = true,
}: {
  row: ThoughtRow
  activity: Activity
  groupOpen?: boolean
}) {
  const [open, toggle] = useDisclosure(row.key)
  const t = useUiText()
  const timing = activity.thoughts[row.key]
  const running = !!timing && timing.ended === undefined
  const now = useClock(running)
  const visible = groupOpen || running || open
  const title = running
    ? `${t('Thinking…')} ${elapsed(now - timing.started, t)}`
    : `${t('Thought')}${timing ? ' ' + elapsed(timing.ended! - timing.started, t) : ''}`
  return (
    <div className="thinking-row process-row" hidden={!visible}>
      <button className="process-toggle" aria-expanded={open} onClick={toggle}>
        <ChevronRight size={14} className={open ? 'disclosure-open' : ''} />
        <Brain size={14} />
        <span>{title}</span>
      </button>
      {visible && open && (
        <div className="process-content">
          <Document text={row.text} />
          {row.message?.desktopDeferred && <DeferredMessage message={row.message} />}
        </div>
      )}
    </div>
  )
}
function Tool({
  row,
  results,
  activity,
  workspace,
  groupOpen,
}: {
  row: ToolRow
  results: Map<string, Message>
  activity: Activity
  workspace: string
  groupOpen: boolean
}) {
  const t = useUiText()
  const [open, toggle] = useDisclosure(row.key)
  const call = { ...row.call, arguments: activity.tools[row.call.id || '']?.args ?? row.call.arguments }
  const status = toolState(call, results, activity.tools)
  const visible = groupOpen || status === 'pending' || status === 'running'
  const result = results.get(row.call.id || '') || activity.tools[row.call.id || '']?.result
  const Icon =
    status === 'running'
      ? LoaderCircle
      : status === 'succeeded'
        ? Check
        : status === 'failed'
          ? CircleAlert
          : Circle
  const label = status === 'failed' ? failureLabel(result) : status
  const diff = useMemo(
    () => call.name === 'edit' && status === 'succeeded' && !result?.desktopDeferred ? countGroupDiff(result?.details?.diff) : undefined,
    [call.name, status, result?.details?.diff, result?.desktopDeferred],
  )
  const written = useMemo(
    () => call.name === 'write' && status === 'succeeded' && !call.desktopDeferred ? countContentLines((call.arguments as Record<string, unknown> | undefined)?.content) : undefined,
    [call.name, status, call.arguments, call.desktopDeferred],
  )
  return (
    <div className={`tool-row process-row tool-${status}`} data-jump-key={`tool:${row.key}`} hidden={!visible}>
      <button className="process-toggle tool-toggle" aria-expanded={open} onClick={toggle}>
        <ChevronRight size={14} className={open ? 'disclosure-open' : ''} />
        <strong>{row.call.name || t('tool')}</strong>
        <span className="tool-info">
          <span className="tool-summary">{toolSummary(call, workspace)}</span>
          {call.name === 'edit' && status === 'succeeded' && (diff ? (
            <span className="tool-call-changes" title={t("Native edit diff · this call only")} aria-label={`${t(diff.added === 1 ? '{count} line added' : '{count} lines added', { count: diff.added })}, ${t(diff.removed === 1 ? '{count} line removed' : '{count} lines removed', { count: diff.removed })}`}>
              <b className="tool-lines-added">+{diff.added}</b>
              <b className="tool-lines-removed">−{diff.removed}</b>
            </span>
          ) : <span className="tool-diff-missing">{t("Diff unavailable")}</span>)}
          {written !== undefined && (
            <span className="tool-write-count" title={t("Submitted content length. Previous content unavailable; this is not a diff.")}>{t("Written")} {written} {written === 1 ? t('line') : t('lines')}
            </span>
          )}
        </span>
        <span className={`tool-state state-${status}`}>
          <Icon size={13} className={status === 'running' ? 'spin' : ''} />
          {t(label)}
        </span>
      </button>
      {visible && open && (
        <div className="tool-output process-content">
          {row.missingCall && <small className="muted">{t('Tool call is in earlier history')}</small>}
          {!row.missingCall && !call.desktopDeferred && !result?.desktopDeferred && (call.name === 'write' || call.name === 'edit') ? (
            <ToolChanges call={call} result={result} status={status} />
          ) : !row.missingCall && !call.desktopDeferred && !result?.desktopDeferred && isWebTool(call.name) ? <WebToolResult name={call.name!} args={call.arguments || {}} result={result} status={status} /> : <>
          {!row.missingCall && <>
            <div className="tool-section-label">{t("Arguments")}</div>
            <pre>{JSON.stringify(call.arguments || {}, null, 2)}</pre>
          </>}
          <div className="tool-section-label">{status === 'running' ? t('Live output') : t('Result')}</div>
          <pre className={status === 'failed' ? 'error-text' : ''}>
            {result
              ? boundedOutput(result)
              : status === 'pending'
                ? t('Waiting to execute…')
                : t('Waiting for output…')}
          </pre>
          </>}
          {call.desktopDeferred && row.message && <DeferredMessage message={row.message} />}
          {result?.desktopDeferred && <DeferredMessage message={result} />}
        </div>
      )}
    </div>
  )
}
function boundedOutput(result: Message) {
  const text = stripAnsi(messageText(result))
  return (
    text.slice(0, 30000) +
    (text.length > 30000
      ? '\n… Output preview limited to 30,000 characters. Full output remains in the native session.'
      : '')
  )
}
function ToolGroup({
  rows,
  results,
  activity,
  workspace,
  onOpenImage,
}: {
  rows: ProcessRow[]
  results: Map<string, Message>
  activity: Activity
  workspace: string
  onOpenImage: (image: LightboxImage) => void
}) {
  const t = useUiText()
  const [open, toggle] = useDisclosure(`group:${rows.find((row) => row.kind === 'tool')!.key}`)
  const { expanded } = useContext(Disclosures)
  const [limit, setLimit] = useState(100)
  const calls = rows.filter((row): row is ToolRow => row.kind === 'tool').map((row) => row.call)
  const attention = (row: ProcessRow) =>
    row.kind === 'thought'
      ? !!expanded[row.key] ||
        (!!activity.thoughts[row.key] && activity.thoughts[row.key].ended === undefined)
      : ['pending', 'running'].includes(toolState(row.call, results, activity.tools))
  const children = rows.filter((row, index) => (open && index < limit) || attention(row))
  const allImages = toolResultImages(calls, results)
  const images = open
    ? toolResultImages(
        children.filter((row): row is ToolRow => row.kind === 'tool').map((row) => row.call),
        results,
      )
    : []
  const stats = groupStatistics(calls, results, activity.tools)
  const heading = t(calls.length === 1 ? '{count} tool call' : '{count} tool calls', { count: calls.length })
  return (
    <section className="tool-group" data-jump-key={`group:${rows.find(row => row.kind === 'tool')!.key}`} aria-label={heading}>
      <div className="tool-group-summary">
        <div className="tool-group-header">
          <button className="process-toggle tool-group-title" aria-expanded={open} onClick={toggle}>
            <ChevronRight size={14} className={open ? 'disclosure-open' : ''} />
            <Layers size={16} />
            <strong>
              {heading}
            </strong>
          </button>
          <div className="tool-group-status" aria-label={t("Tool execution status")}>
            {stats.states.succeeded === calls.length ? (
              <span className="status-badge state-succeeded">
                <Check size={12} />
                {calls.some(call => isWebTool(call.name)) ? t('Calls completed') : t('All succeeded')}
              </span>
            ) : (
              <>
                {stats.states.succeeded > 0 && (
                  <span className="status-badge state-succeeded">
                    <Check size={12} />
                    {t('{count} succeeded', { count: stats.states.succeeded })}</span>
                )}
                {stats.states.failed > 0 && (
                  <span className="status-badge state-failed">
                    <CircleAlert size={12} />
                    {t('{count} failed', { count: stats.states.failed })}</span>
                )}
                {stats.states.running > 0 && (
                  <span className="status-badge state-running">
                    <LoaderCircle size={12} className="spin" />
                    {t('{count} running', { count: stats.states.running })}</span>
                )}
                {stats.states.pending > 0 && (
                  <span className="status-badge">
                    <Circle size={11} />
                    {t('{count} pending', { count: stats.states.pending })}</span>
                )}
              </>
            )}
          </div>
        </div>
        <div className="tool-group-tags" aria-label={t("Tool breakdown")}>
          {[...stats.tools].map(([name, count]) => (
            <span className="tool-tag" key={name}>
              <span>{name}</span>
              <span className="tool-tag-count">{count}</span>
            </span>
          ))}
          {!!allImages.length && (
            <span className="tool-tag" title={t("Image results from this group")}>
              <span>{t("images")}</span>
              <span className="tool-tag-count">{allImages.length}</span>
            </span>
          )}
          {stats.tools.has('edit') && (
            <span className="tool-diff-tag" title={t("Cumulative successful edit diffs, not a Git net diff")}>
              <span>{t("Changes")}</span>
              <b className="state-succeeded">+{stats.added}</b>
              <b className="state-failed">−{stats.removed}</b>
            </span>
          )}
          {stats.unavailable > 0 && (
            <span className="tool-diff-unavailable">
              {t(stats.unavailable === 1 ? '{count} edit diff unavailable' : '{count} edit diffs unavailable', { count: stats.unavailable })}</span>
          )}
        </div>
      </div>
      {open && <ToolImageGrid images={images} onOpen={onOpenImage} />}
      <div className="tool-group-children">
        {children.map((row) =>
          row.kind === 'tool' ? (
            <Tool
              key={row.key}
              row={row}
              results={results}
              activity={activity}
              workspace={workspace}
              groupOpen={open}
            />
          ) : (
            <Thinking key={row.key} row={row} activity={activity} groupOpen={open} />
          ),
        )}
        {open && rows.length > limit && (
          <button className="load-earlier" onClick={() => setLimit((n) => n + 100)}>{t('Show more calls ({count})', { count: rows.length - limit })}
          </button>
        )}
      </div>
    </section>
  )
}
const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n))
function RunEnding({ metrics }: { metrics: RunMetrics }) {
  const t = useUiText()
  const tps =
    metrics.output !== undefined && metrics.output > 0 && metrics.generationMs > 0
      ? (metrics.output / (metrics.generationMs / 1000)).toFixed(1)
      : '—'
  return (
    <div className="run-metrics" aria-label={t("Response statistics")}>
      <span>
        <Clock3 size={13} />
        {elapsed(metrics.totalMs, t)}
      </span>
      <span title={t("Output tokens / summed model-turn time, including TTFT; excludes tool execution time")}>
        {tps} {t("tok/s")}</span>
      {metrics.ttftMs !== undefined && <span>{t("TTFT") + ' '}{(metrics.ttftMs / 1000).toFixed(1)}{t("s")}</span>}
      {metrics.input !== undefined && <span>{t("in") + ' '}{tokens(metrics.input)}</span>}
      {metrics.output !== undefined && <span>{t("out") + ' '}{tokens(metrics.output)}</span>}
      {metrics.stallMs > 0 && (
        <span className="state-running">{t("stall")}{metrics.stallCount}× / {(metrics.stallMs / 1000).toFixed(1)}{t("s")}</span>
      )}
      {!!metrics.cost && !!metrics.totalTokens && (
        <span title={t("Effective cost per million total tokens, not total charge")}>{t("rate $")}{((metrics.cost / metrics.totalTokens) * 1_000_000).toFixed(2)}{t("/M")}</span>
      )}
    </div>
  )
}
function Working({ active }: { active?: Activity['active'] }) {
  const t = useUiText()
  const now = useClock(!!active)
  return (
    <div className="working" role="status">
      <LoaderCircle size={14} className="spin" />
      {active ? `${t(active.phase)}… ${elapsed(now - active.started, t)}` : t('Pi is working')}
    </div>
  )
}
export const Conversation = memo(
  function Conversation({
    messages: latestMessages,
    history,
    busy,
    activity = noActivity,
    workspace = '',
    handle,
    active = true,
    modelProvider,
    onSubagentDraft,
    requestNavigation,
    searchJump,
    onRefreshHistory,
  }: {
    messages: Message[]
    history?: HistoryWindow
    busy: boolean
    activity?: Activity
    workspace?: string
    handle?: string
    active?: boolean
    modelProvider?: string
    onSubagentDraft?: (request: SupervisorRequest) => void
    requestNavigation?: { requestId: string; sequence: number }
    searchJump?: { text?: string; sequence: number; snippet?: string }
    onRefreshHistory?: () => Promise<void>
  }) {
  const t = useUiText()
    const archive = useHistory(latestMessages, history, handle, onRefreshHistory)
    const messages = archive.messages
    const paged = !!history && !!handle
    const scroll = useRef<HTMLDivElement>(null)
    const follow = useRef(true)
    const [away, setAway] = useState(false)
    const [visible, setVisible] = useState(100)
    const anchor = useRef<{ key?: string; top: number; height: number; scrollTop: number }>()
    const loadHistory = (direction: 'older' | 'newer') => {
      const el = scroll.current
      if (el) {
        const top = el.getBoundingClientRect().top
        const candidates = [...el.querySelectorAll<HTMLElement>('[data-jump-key]')]
        const row = candidates.find(row => { const box = row.getBoundingClientRect(); return box.height > 0 && box.top >= top && box.top < top + el.clientHeight })
          ?? candidates.find(row => row.getBoundingClientRect().bottom > top)
        anchor.current = { key: row?.dataset.jumpKey, top: row?.getBoundingClientRect().top ?? 0, height: el.scrollHeight, scrollTop: el.scrollTop }
      }
      follow.current = false
      setVisible(1000)
      void archive.load(direction)
    }
    useLayoutEffect(() => {
      const saved = anchor.current, el = scroll.current
      if (!saved || !el || archive.loading) return
      const row = [...el.querySelectorAll<HTMLElement>('[data-jump-key]')].find(row => row.dataset.jumpKey === saved.key)
      el.scrollTop = row ? el.scrollTop + row.getBoundingClientRect().top - saved.top : saved.scrollTop + Math.max(0, el.scrollHeight - saved.height)
      anchor.current = undefined
    }, [messages, archive.loading])
    const [expanded, setExpanded] = useState<Record<string, boolean>>({})
    const [lightbox, setLightbox] = useState<LightboxImage>()
    const toggle = useCallback((key: string) => setExpanded((old) => ({ ...old, [key]: !old[key] })), [])
    const openImage = useCallback((image: LightboxImage) => setLightbox(image), [])
    const closeImage = useCallback(() => setLightbox(undefined), [])
    const disclosures = useMemo(() => ({ expanded, toggle }), [expanded, toggle])
    const results = useMemo(() => {
      const map = new Map<string, Message>()
      for (const [id, tool] of Object.entries(activity.tools))
        if (tool.result && ['succeeded', 'failed'].includes(tool.status)) map.set(id, tool.result)
      for (const message of messages)
        if (message.role === 'toolResult') map.set(message.toolCallId || '', message)
      return map
    }, [messages, activity.tools])
    // Paginate projected rows rather than cutting through a tool group or orphaning results.
    const rows = useMemo(() => projectTranscript(messages), [messages])
    const [finding, setFinding] = useState(false)
    const [query, setQuery] = useState('')
    const [cursor, setCursor] = useState(0)
    const field = useRef<HTMLInputElement>(null)
    const previousFocus = useRef<HTMLElement | null>(null)
    const hits = useMemo(() => {
      const term = query.trim().toLowerCase()
      if (!active || !finding || !term) return []
      return rows.flatMap((row, index) => {
        const text = row.kind === 'text' ? row.text : row.kind === 'message' && row.message.role === 'user'
          ? userMessageView(row.message).text : row.kind === 'message' && row.message.role === 'assistant' ? messageText(row.message) : ''
        return text?.toLowerCase().includes(term) ? [index] : []
      })
    }, [rows, active, finding, query])
    const [jumpKey, setJumpKey] = useState<string>()
    const lastJump = useRef<number>()
    const [remoteJump, setRemoteJump] = useState<number>()
    const remoteJumpRequest = useRef<number>()
    useEffect(() => {
      if (!paged || !active || !searchJump?.text || remoteJumpRequest.current === searchJump.sequence) return
      remoteJumpRequest.current = searchJump.sequence
      follow.current = false
      void archive.search({ query: searchJump.text, snippet: searchJump.snippet, from: -1 }).then(result => { if (result) setRemoteJump(searchJump.sequence) })
    }, [paged, active, searchJump, archive.search])
    useEffect(() => {
      if (paged && remoteJump !== searchJump?.sequence) return
      if (!active || !searchJump?.text || lastJump.current === searchJump.sequence) return
      const term = searchJump.text.toLowerCase(), snippet = searchJump.snippet?.toLowerCase() || term
      const at = snippet.indexOf(term)
      // Disk search snippets can include adjacent messages. Match their surrounding text
      // rather than blindly jumping to the first occurrence in the current branch.
      let best = -1, score = -1
      rows.forEach((row, index) => {
        const text = (row.kind === 'text' ? row.text : row.kind === 'message' && row.message.role === 'user' ? userMessageView(row.message).text : row.kind === 'message' && row.message.role === 'assistant' ? messageText(row.message) : '')?.toLowerCase() || ''
        for (let p = text.indexOf(term); p !== -1; p = text.indexOf(term, p + term.length)) {
          let l = 0, r = term.length
          while (l < p && l < at && text[p-l-1] === snippet[at-l-1]) l++
          while (p+r < text.length && at+r < snippet.length && text[p+r] === snippet[at+r]) r++
          if (l+r > score) { best = index; score = l+r }
        }
      })
      if (best < 0) return
      follow.current = false
      if (rows.length-best > visible) { setVisible(rows.length-best); return }
      const target = scroll.current?.querySelector(`[data-jump-key="${CSS.escape(rows[best].key)}"]`)
      if (!target) return
      lastJump.current = searchJump.sequence; setJumpKey(rows[best].key)
      target.scrollIntoView?.({block:'center'})
    }, [active, rows, visible, searchJump, paged, remoteJump])
    useEffect(() => { if (jumpKey) { const timer = setTimeout(() => setJumpKey(undefined), 1800); return () => clearTimeout(timer) } }, [jumpKey, searchJump?.sequence])
    const [remoteIndex, setRemoteIndex] = useState(-1)
    const remoteFind = useCallback(async (query: string, direction = 1, from = -1) => {
      const result = await archive.search({ query, direction, from })
      if (result) setRemoteIndex(result.index)
    }, [archive.search])
    useEffect(() => {
      if (!paged || !active || !finding || !query.trim()) return
      setRemoteIndex(-1)
      const timer = setTimeout(() => { follow.current = false; void remoteFind(query) }, 180)
      return () => { clearTimeout(timer); archive.cancelSearch() }
    }, [paged, active, finding, query, remoteFind, archive.cancelSearch])
    const position = Math.min(cursor, Math.max(0, hits.length - 1))
    const hit = paged ? rows.findIndex(row => (row.kind === 'text' || row.kind === 'message') && row.message?.desktopIndex === remoteIndex) : hits[position]
    const hitKey = rows[hit]?.key
    const hasHit = paged ? remoteIndex >= 0 : hits.length > 0
    const step = (delta: number) => {
      if (paged) { follow.current = false; void remoteFind(query, delta, remoteIndex < 0 ? -1 : remoteIndex) }
      else if (hits.length) setCursor((position + delta + hits.length) % hits.length)
    }
    const closeFind = () => { archive.cancelSearch(); setFinding(false); previousFocus.current?.focus({ preventScroll: true }) }
    useEffect(() => {
      if (!active) return
      const open = (e: KeyboardEvent) => {
        if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f' || document.querySelector('[aria-modal="true"],dialog[open]')) return
        e.preventDefault()
        if (!field.current) previousFocus.current = document.activeElement as HTMLElement
        setFinding(true); field.current?.focus(); field.current?.select()
      }
      window.addEventListener('keydown', open)
      return () => window.removeEventListener('keydown', open)
    }, [active])
    useEffect(() => {
      if (hitKey === undefined) return
      follow.current = false
      if (rows.length - hit > visible) { setVisible(rows.length - hit); return }
      scroll.current?.querySelector('[data-find-current]')?.scrollIntoView?.({ block: 'center' })
    }, [hitKey, hit, visible, rows.length])
    const requestIds = useMemo(() => new Set(messages.flatMap(message => { const request = supervisorRequest(message); return request ? [request.requestId] : [] })), [messages])
    const [localNavigation, setLocalNavigation] = useState<{ requestId: string; sequence: number }>()
    const navigateRequest = (requestId: string) => setLocalNavigation(old => ({ requestId, sequence: (old?.sequence ?? 0) + 1 }))
    const [pendingRequest, setPendingRequest] = useState<string>()
    useEffect(() => { if (requestNavigation) setPendingRequest(requestNavigation.requestId) }, [requestNavigation])
    useEffect(() => { if (localNavigation) setPendingRequest(localNavigation.requestId) }, [localNavigation])
    const requestLookup = useRef<string>()
    useEffect(() => {
      if (!pendingRequest || !active) return
      const index = rows.findLastIndex(row => row.kind === 'message' && supervisorRequest(row.message)?.requestId === pendingRequest)
      if (index === -1) {
        if (paged && requestLookup.current !== pendingRequest) {
          requestLookup.current = pendingRequest
          void archive.search({ requestId: pendingRequest }).then(result => {
            if (!result || result.index === -1) {
              if (requestLookup.current === pendingRequest) requestLookup.current = undefined
              setPendingRequest(old => old === pendingRequest ? undefined : old)
            }
          })
        } else if (!paged) setPendingRequest(undefined)
        return
      }
      requestLookup.current = undefined
      follow.current = false
      if (rows.length - index > visible) { setVisible(rows.length - index); return }
      const target = [...(scroll.current?.querySelectorAll<HTMLElement>('[data-supervisor-request]') ?? [])].findLast(el => el.dataset.supervisorRequest === pendingRequest)
      target?.scrollIntoView?.({ block: 'center' }); target?.focus({ preventScroll: true })
      setPendingRequest(undefined)
    }, [pendingRequest, rows, visible, active, paged, archive.search])
    useEffect(() => {
      if (active && follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
    }, [messages, busy, activity.tools, activity.compaction, active])
    return (
      <ActiveSurface.Provider value={active}>
        <Disclosures.Provider value={disclosures}>
          <div className="conversation-wrap">
            {finding && active && <div className="conversation-find" role="search" onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind() }
              if (e.key === 'Enter' && e.target === field.current) { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
            }}>
              <Search size={15} aria-hidden="true" />
              <input autoFocus ref={field} value={query} placeholder={t('Find in conversation')} aria-label={t('Find in conversation')} onChange={e => { setQuery(e.target.value); setCursor(0) }} />
              <small role="status">{query.trim() && (archive.loading ? t('Loading history…') : paged && hasHit ? t('Message {position} of {total}', { position: remoteIndex + 1, total: archive.window?.total ?? 0 }) : hits.length && !paged ? `${position + 1} / ${hits.length}` : t('No matching messages'))}</small>
              <button disabled={!hasHit || archive.loading} aria-label={t('Previous result')} onClick={() => step(-1)}><ChevronUp size={15} /></button>
              <button disabled={!hasHit || archive.loading} aria-label={t('Next result')} onClick={() => step(1)}><ChevronDown size={15} /></button>
              <button aria-label={t('Close search')} onClick={closeFind}><X size={14} /></button>
            </div>}
            <div
              ref={scroll}
              className="conversation"
              data-history-start={archive.window?.start}
              data-history-end={archive.window?.end}
              data-history-count={paged ? messages.length : undefined}
              tabIndex={-1}
              aria-label={t("Conversation")}
              onScroll={(e) => {
                if (!active) return
                const el = e.currentTarget
                follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100
                setAway(!follow.current)
              }}
            >
              <div className="reading-column">
                {archive.error && <p role="alert" className="inline-error">{archive.error}</p>}
                {paged && <div className="history-navigation">
                  {!!archive.window?.start && <button className="load-earlier" disabled={archive.loading} onClick={() => loadHistory('older')}>{t(archive.loading ? 'Loading history…' : 'Load earlier history')}</button>}
                  {(archive.browsing || archive.error) && <button className="load-earlier" disabled={archive.loading} onClick={() => { follow.current = true; void archive.latest(); setVisible(100) }}>{t('Return to latest')}</button>}
                </div>}
                {rows.length > visible && (
                  <button
                    className="load-earlier"
                    onClick={() => {
                      follow.current = false
                      setVisible((n) => n + 100)
                    }}
                  >{t('Show earlier messages ({count})', { count: rows.length - visible })}
                  </button>
                )}
                {rows.slice(-visible).map((row) => {
                  if (row.kind === 'deferred') return <DeferredMessage key={row.key} message={row.message} />
                  if (row.kind === 'ending')
                    return activity.completed[row.messageKey] ? (
                      <RunEnding key={row.key} metrics={activity.completed[row.messageKey]} />
                    ) : null
                  if (row.kind === 'group')
                    return (
                      <ToolGroup
                        key={row.key}
                        rows={row.children}
                        results={results}
                        activity={activity}
                        workspace={workspace}
                        onOpenImage={openImage}
                      />
                    )
                  if (row.kind === 'thought') return <Thinking key={row.key} row={row} activity={activity} />
                  if (row.kind === 'tool') return null
                  if (row.kind === 'text')
                    return (
                      <article className="message assistant-message" data-jump-key={row.key} data-find-current={row.key === hitKey || row.key === jumpKey || undefined} key={row.key}>
                        {row.executionScript
                          ? <ExecutionScript text={row.text} rowKey={row.key} reveal={(finding && row.key === hitKey) || row.key === jumpKey} />
                          : <Document text={row.text} />}
                      </article>
                    )
                  if (row.kind === 'notice')
                    return (
                      <div key={row.key} role="alert" className="inline-error">
                        {row.message.errorMessage ||
                          t(row.message.stopReason === 'aborted'
                            ? 'Response stopped'
                            : 'Response ended before completion')}
                      </div>
                    )
                  if (row.message.role === 'desktopNotice') {
                    const text = messageText(row.message)
                    const level = row.message.details?.level || 'info'
                    return (
                      <aside
                        key={row.key}
                        className={`session-notice notice-${level}`}
                        role={level === 'error' ? 'alert' : 'status'}
                      >
                        <span className="notice-label">
                          {level === 'error' ? t('Error') : level === 'warning' ? t('Notice') : t('Session update')}
                        </span>
                        {text.length > 1200 ? (
                          <details>
                            <summary>{text.slice(0, 180)}…</summary>
                            <pre>{text}</pre>
                          </details>
                        ) : (
                          <p>{text}</p>
                        )}
                      </aside>
                    )
                  }
                  if (row.message.role === 'compactionSummary') {
                    if (activity.compaction?.result?.summary === row.message.summary) return null
                    return (
                      <CompactionNotice
                        key={row.key}
                        value={{
                          status: 'complete',
                          result: { summary: row.message.summary, tokensBefore: row.message.tokensBefore },
                          notices: [],
                        }}
                      />
                    )
                  }
                  const notice = subagentNotice(row.message, t)
                  if (notice) return <SubagentNotice key={row.key} message={row.message} view={notice} onDraft={onSubagentDraft} onRequest={navigateRequest} requestIds={requestIds} />
                  if (row.message.role === 'custom' && backgroundNotice(row.message)) {
                    return <WebBackgroundNotice key={row.key} message={row.message} />
                  }
                  if (row.message.role === 'custom' && row.message.customType === 'web-search-results') {
                    return <WebToolResult key={row.key} name="web_search" args={{}} result={row.message} status={row.message.isError || row.message.details?.error ? 'failed' : 'succeeded'} />
                  }
                  const user = row.message.role === 'user'
                  const view = user ? userMessageView(row.message) : undefined
                  const text = view?.text ?? messageText(row.message)
                  return (
                    <article
                      key={row.key}
                      data-jump-key={row.key}
                      data-find-current={row.key === hitKey || row.key === jumpKey || undefined}
                      className={`message ${user ? 'user-message' : 'assistant-message'}`}
                    >
                      {text && (user ? <div className="user-bubble">{text}</div> : <Document text={text} />)}
                      {view && (
                        <UserAttachments
                          images={view.images}
                          files={view.files}
                          handle={handle}
                          onOpen={openImage}
                        />
                      )}
                      {!user &&
                        Array.isArray(row.message.content) &&
                        row.message.content.some((b) => b.type === 'image') && (
                          <small className="muted">{t("Image attachment retained in Pi session")}</small>
                        )}
                    </article>
                  )
                })}
                {paged && archive.browsing && archive.window && archive.window.end < (history?.total ?? archive.window.total) && <button className="load-earlier" disabled={archive.loading} onClick={() => loadHistory('newer')}>{t('Load newer history')}</button>}
                {activity.compaction && (
                  <CompactionNotice value={activity.compaction} modelProvider={modelProvider} />
                )}
                {(busy || activity.active) && activity.compaction?.status !== 'running' && (
                  <Working active={activity.active} />
                )}
              </div>
            </div>
            {active && Object.values(expanded).some(Boolean) && (
              <button className="collapse-disclosures icon-button" aria-label={t('Collapse all details')} onClick={() => {
                setExpanded({}); scroll.current?.focus({ preventScroll: true })
              }}>
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 4h12v8H4zM5.5 14.5h9M7 17h6" /></svg>
                <span aria-hidden="true">{t('Collapse all details')}</span>
              </button>
            )}
            {(away || archive.browsing) && (
              <button
                className="jump-bottom icon-button"
                title={t("Jump to latest")}
                aria-label={t("Jump to latest")}
                onClick={() => {
                  follow.current = true
                  if (archive.browsing) { archive.latest(); setVisible(100) }
                  scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' })
                }}
              >
                <ArrowDown size={17} />
              </button>
            )}
          </div>
          <ImageLightbox item={lightbox} onClose={closeImage} />
        </Disclosures.Provider>
      </ActiveSurface.Provider>
    )
  },
  (previous, next) => previous.active === false && next.active === false,
)
