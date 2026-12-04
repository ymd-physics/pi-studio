import { useContext, useLayoutEffect, useRef, useState } from 'react'
import type { Message } from '../../../../packages/shared/desktop'
import type { HistoryChunk } from '../../../../packages/shared/history'
import { MarkdownOrigin } from './MarkdownLinks'
import { useUiText } from './language'

/** One bounded chunk at a time; opening details never hydrates the full transcript. */
export function DeferredMessage({ message }: { message: Message }) {
  const t = useUiText(), handle = useContext(MarkdownOrigin)?.handle
  const [chunk, setChunk] = useState<HistoryChunk>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const generation = message.desktopId?.split(':')[0]
  useLayoutEffect(() => {
    sequence.current++; setChunk(undefined); setLoading(false); setError('')
    return () => { sequence.current++ }
  }, [handle, generation, message.desktopIndex])
  const load = async (cursor?: string) => {
    if (!handle || !generation || message.desktopIndex === undefined) return
    const id = ++sequence.current
    setLoading(true); setError('')
    try {
      const next = await window.desktop.command('desktop_history_content', { generation, index: message.desktopIndex, cursor }, handle)
      if (id === sequence.current) setChunk(next)
    } catch (error) { if (id === sequence.current) setError(String(error)) }
    finally { if (id === sequence.current) setLoading(false) }
  }
  if (!generation || message.desktopIndex === undefined) return <small className="muted">{t('Large message preview — full details available after completion')}</small>
  return <details key={`${handle}:${generation}:${message.desktopIndex}`} className="history-details" onToggle={event => {
    if (event.currentTarget.open && !chunk && !loading) void load()
    if (!event.currentTarget.open) { sequence.current++; setChunk(undefined); setLoading(false); setError('') }
  }}>
    <summary>{t('Large message preview · view full details')}</summary>
    {chunk && <pre>{chunk.text}</pre>}
    {error && <p role="alert">{error}</p>}
    {loading ? <small role="status">{t('Loading history…')}</small> : <>
      {(chunk?.cursor || error) && <button onClick={() => void load(error ? undefined : chunk?.cursor)}>{t(error ? 'Retry' : 'Next content page')}</button>}
      {chunk && <button onClick={() => void load()}>{t('Start of content')}</button>}
    </>}
  </details>
}
