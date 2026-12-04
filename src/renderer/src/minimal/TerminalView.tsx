import { useUiText } from './language'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Eraser, PanelLeft, X } from 'lucide-react'
import type { TerminalInfo, TerminalTransport } from '../../../../packages/shared/terminal'
import { BubbleButton } from './BubbleButton'
import '@xterm/xterm/css/xterm.css'
import './terminal-view.css'

export interface TerminalViewProps {
  info: TerminalInfo
  visible: boolean
  transport: TerminalTransport
  workspaceName?: string
  terminalFontSize?: number | 'auto'
  onFontSizeChange(value: number | 'auto'): void
  toggleSidebar(): void
  onQuote?(text: string): void
  onClose(): void
  action?: { id: string; name: 'clear'; sequence: number }
  onError?(error: unknown): void
}
type Terminal = import('@xterm/xterm').Terminal
type FitAddon = import('@xterm/addon-fit').FitAddon
const encoder = new TextEncoder()
function terminalTheme() {
  const css = getComputedStyle(document.documentElement)
  const color = (key: string) => css.getPropertyValue(key).trim() || undefined
  const foreground = color('--text'), background = color('--canvas')
  return { background, foreground, cursor: color('--accent'), cursorAccent: background, selectionBackground: color('--accent-soft') }
}

export function TerminalView({ info, visible, transport, workspaceName, terminalFontSize = 'auto', onFontSizeChange, toggleSidebar, onClose, onQuote, action, onError }: TerminalViewProps) {
  const t = useUiText()
  const root = useRef<HTMLElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const latest = useRef({ info, visible, onError })
  latest.current = { info, visible, onError }
  const [error, setError] = useState('')
  const report = useCallback((value: unknown) => {
    const message = value instanceof Error ? value.message : String(value)
    setError(message)
    latest.current.onError?.(value)
  }, [])
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 760)
  const automaticSize = narrow ? 14 : 15
  const fontSize = typeof terminalFontSize === 'number' && Number.isFinite(terminalFontSize) ? Math.max(10, Math.min(22, terminalFontSize)) : automaticSize
  const fontRef = useRef(fontSize)
  fontRef.current = fontSize
  const fitFrame = useRef<number | null>(null)
  const lastGrid = useRef('')
  const [menu, setMenu] = useState<{ x: number; y: number; selection: string }>()
  const menuNode = useRef<HTMLDivElement>(null)
  const refit = useCallback(() => {
    if (fitFrame.current !== null) return
    fitFrame.current = requestAnimationFrame(() => {
      fitFrame.current = null
      if (!latest.current.visible || latest.current.info.state === 'exited' || !host.current?.clientWidth || !host.current.clientHeight || !term.current || !fit.current) return
      try {
        fit.current.fit()
        const grid = `${latest.current.info.id}:${term.current.cols}:${term.current.rows}`
        if (grid !== lastGrid.current) {
          lastGrid.current = grid
          void transport.resize(latest.current.info.id, term.current.cols, term.current.rows).catch(report)
        }
      } catch (error) { report(error) }
    })
  }, [transport, report])
  useEffect(() => {
    const resize = () => { setNarrow(window.innerWidth <= 760); refit() }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [refit])
  useLayoutEffect(() => {
    if (term.current) term.current.options.fontSize = fontSize
    refit()
  }, [fontSize, visible, refit])
  useEffect(() => {
    if (term.current) term.current.options.disableStdin = info.state === 'exited'
  }, [info.state])
  useEffect(() => { setError('') }, [info.id])

  useEffect(() => {
    let disposed = false
    let unsubscribe = () => {}
    let instance: Terminal | undefined
    let observer: ResizeObserver | undefined
    let themeObserver: MutationObserver | undefined
    const queue: Array<{ data: string }> = []
    let queuedBytes = 0, writing = false
    const id = info.id
    const isExited = () => latest.current.info.state === 'exited'
    const flush = async () => {
      if (writing || disposed) return
      writing = true
      while (queue.length && !disposed && !isExited()) {
        const item = queue[0]
        let end = Math.min(4096, item.data.length)
        if (end < item.data.length && /[\uD800-\uDBFF]/.test(item.data[end - 1])) end--
        const chunk = item.data.slice(0, end)
        try { await transport.write(id, chunk) }
        catch (error) {
          queue.length = 0; queuedBytes = 0
          if (!disposed && !isExited()) report(error)
          break
        }
        queuedBytes -= encoder.encode(chunk).length
        item.data = item.data.slice(end)
        if (!item.data) queue.shift()
      }
      writing = false
    }
    const start = async () => {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')])
        if (disposed || !host.current) return
        instance = new Terminal({ scrollback: 3000, fontFamily: "'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace", fontSize: fontRef.current,
          disableStdin: latest.current.info.state === 'exited', convertEol: false, cursorBlink: true, cursorInactiveStyle: 'none', allowProposedApi: false })
        const addon = new FitAddon()
        instance.loadAddon(addon)
        instance.open(host.current)
        term.current = instance; fit.current = addon
        instance.attachCustomKeyEventHandler?.((event) => !(event.metaKey && ['=', '+', '-', '0'].includes(event.key)))
        const theme = () => { if (instance) instance.options.theme = terminalTheme() }
        theme()
        themeObserver = new MutationObserver(theme)
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
        instance.onData((data) => {
          if (disposed || latest.current.info.state === 'exited') return
          const size = encoder.encode(data).length
          if (queuedBytes + size > 65536) { report(new Error('Terminal input buffer is full; this input was not sent')); return }
          queue.push({ data }); queuedBytes += size
          void flush()
        })
        unsubscribe = transport.onOutput((packet) => {
          if (packet.id !== id || disposed || !instance) return
          instance.write(packet.data, () => { if (!disposed) void transport.acknowledge(id, packet.sequence).catch(report) })
        })
        if (typeof ResizeObserver !== 'undefined') { observer = new ResizeObserver(refit); observer.observe(host.current) }
        await transport.attach(id)
        if (!disposed) {
          refit()
          if (latest.current.visible && !document.querySelector('dialog[open], [role="dialog"]') && (!document.activeElement || document.activeElement === document.body || root.current?.contains(document.activeElement))) instance.focus()
        }
      } catch (error) { if (!disposed) report(error) }
    }
    void start()
    return () => {
      disposed = true; queue.length = 0; queuedBytes = 0
      unsubscribe(); observer?.disconnect(); themeObserver?.disconnect()
      if (fitFrame.current !== null) { cancelAnimationFrame(fitFrame.current); fitFrame.current = null }
      instance?.dispose()
      if (term.current === instance) { term.current = null; fit.current = null; lastGrid.current = '' }
    }
  }, [info.id, transport, refit, report])
  useEffect(() => { if (action?.id === info.id && action.name === 'clear') term.current?.clear() }, [action?.id, action?.name, action?.sequence, info.id])
  const previouslyVisible = useRef(false)
  useEffect(() => {
    const entering = visible && !previouslyVisible.current
    previouslyVisible.current = visible
    if (!visible || info.state === 'exited' || document.querySelector('dialog[open], [role="dialog"]')) return
    const active = document.activeElement
    if (!entering && active !== document.body && active && !root.current?.contains(active)) return
    term.current?.focus()
  }, [visible, info.state])

  useEffect(() => {
    if (!menu) return
    menuNode.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const close = () => setMenu(undefined)
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close(); term.current?.focus() } }
    window.addEventListener('pointerdown', close); window.addEventListener('resize', close); window.addEventListener('blur', close); window.addEventListener('keydown', key)
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('resize', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key) }
  }, [menu])
  const context = (event: React.MouseEvent) => {
    event.preventDefault()
    setMenu({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 208)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 130)), selection: term.current?.getSelection() || '' })
  }
  const paste = async () => {
    setMenu(undefined)
    try {
      const text = await transport.pasteText()
      if (latest.current.info.state === 'exited') return
      if (encoder.encode(text).length > 60 * 1024) throw new Error('Terminal paste exceeds 60 KiB; no input was sent')
      term.current?.paste(text); term.current?.focus()
    } catch (error) { report(error) }
  }
  const title = workspaceName || info.workspace.split('/').filter(Boolean).at(-1) || info.workspace
  return <section ref={root} className="terminal-view" hidden={!visible} aria-label={t('Terminal {name}', { name: info.name })}>
    <header className="topbar terminal-view__header">
      <button className="icon-button" onClick={toggleSidebar} aria-label={t("Toggle sidebar")} title={t("Toggle sidebar")}><PanelLeft size={18} /></button>
      <div className="breadcrumbs"><span>{title}</span><ChevronRight size={12} /><strong title={info.name}>{info.name}</strong></div>
      <div className="header-actions terminal-view__header-actions"><BubbleButton />
        <div className="terminal-font-control" role="group" aria-label={t("Terminal font size")}>
          <button aria-label={t("Decrease terminal font size")} disabled={fontSize <= 10} onClick={() => onFontSizeChange(fontSize - 1)}>{t("A−")}</button>
          <button aria-label={t("Increase terminal font size")} disabled={fontSize >= 22} onClick={() => onFontSizeChange(fontSize + 1)}>{t("A+")}</button>
        </div>
        <span className="terminal-shell-badge">{info.shell.split('/').at(-1)}</span>
        <button className="icon-button" aria-label={t("Clear terminal output")} title={t("Clear output")} onClick={() => term.current?.clear()}><Eraser size={15} /></button>
        <button className="icon-button" aria-label={t("Close terminal")} title={t("Close terminal")} onClick={onClose}><X size={15} /></button>
      </div>
    </header>
    {(error || info.reason) && <div role={error ? 'alert' : 'status'} className={`banner ${error ? 'error' : ''}`}><span>{t(error || info.reason || '')}</span>{error && <button className="icon-button" aria-label={t("Dismiss terminal error")} onClick={() => setError('')}><X size={14} /></button>}</div>}
    <div className="terminal-view__body" style={{ fontSize }}>
      <div className="terminal-view__output" onContextMenu={context}><div ref={host} className="terminal-view__xterm" aria-label={t("Terminal output")} /></div>
      <footer className="terminal-view__status"><span><i />{t("Local session") + ' '}<span>·</span> {info.state === 'exited' ? t('Exited {code}', { code: info.exitCode ?? '' }) : t('Temporary until App quit')}</span><span className="terminal-view__native-environments">{info.environment?.conda && <span className="terminal-view__environment" title={`conda: ${info.environment.conda}`}>conda: {info.environment.conda}</span>}{info.environment?.venv && <span className="terminal-view__environment" title={`venv: ${info.environment.venv}`}>venv: {info.environment.venv}</span>}</span><span>{info.shell.split('/').at(-1)}{' ' + t("· UTF-8")}</span></footer>
    </div>
    {menu && <div ref={menuNode} className="menu terminal-output-menu" role="menu" aria-label={t("Terminal text actions")} style={{ left: menu.x, top: menu.y }} onPointerDown={(event) => event.stopPropagation()}>
      {onQuote && menu.selection && <button role="menuitem" onClick={() => { onQuote(menu.selection); setMenu(undefined) }}>{t('Quote in conversation…')}</button>}
      <button role="menuitem" disabled={!menu.selection} onClick={() => { const text = menu.selection; setMenu(undefined); void transport.copyText(text).catch(report) }}>{t("Copy")}</button>
      <button role="menuitem" disabled={info.state === 'exited'} onClick={() => void paste()}>{t("Paste")}</button>
      <button role="menuitem" onClick={() => { term.current?.selectAll(); setMenu(undefined) }}>{t("Select all")}</button>
    </div>}
  </section>
}
