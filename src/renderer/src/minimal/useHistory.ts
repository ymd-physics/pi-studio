import { useCallback, useEffect, useRef, useState } from 'react'
import type { Message } from '../../../../packages/shared/desktop'
import type { HistoryPage, HistoryWindow } from '../../../../packages/shared/history'
import { mergeHistory } from './history'

export function useHistory(latest: Message[], history: HistoryWindow | undefined, handle?: string, refresh?: () => Promise<void>) {
  const [archive, setArchive] = useState<HistoryPage>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const pendingSearch = useRef<number>()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; sequence.current++ }
  }, [handle])
  useEffect(() => { sequence.current++; setArchive(undefined); setError(''); setLoading(false) }, [history?.generation, handle])
  const indexed = latest.filter(message => message.desktopIndex !== undefined)
  const tail = history ? { ...history, messages: indexed,
    start: indexed[0]?.desktopIndex ?? history.start,
    end: (indexed.at(-1)?.desktopIndex ?? history.end - 1) + 1,
    total: Math.max(history.total, (indexed.at(-1)?.desktopIndex ?? -1) + 1),
  } : undefined
  const currentArchive = archive && archive.generation === history?.generation ? archive : undefined
  const window = currentArchive ?? tail
  const run = useCallback(async (operation: string, args: Record<string, unknown>, apply: (value: any) => void) => {
    if (!history || !handle) return
    const id = ++sequence.current
    pendingSearch.current = operation === 'desktop_history_search' ? id : undefined
    setLoading(true); setError('')
    try {
      const value = await globalThis.window.desktop.command(operation, { ...args, generation: history.generation }, handle)
      if (!alive.current || sequence.current !== id) return
      apply(value)
      return value
    } catch (error) {
      if (alive.current && sequence.current === id) setError(String(error))
    } finally { if (alive.current && sequence.current === id) setLoading(false) }
  }, [history?.generation, handle])
  const load = async (direction: 'older' | 'newer') => {
    if (!window || loading) return
    await run('desktop_history_page', direction === 'older' ? { before: window.start } : { after: window.end },
      page => setArchive(mergeHistory(window, page, direction)))
  }
  const search = useCallback(async (args: Record<string, unknown>) => run('desktop_history_search', args, result => {
    if (result.page) setArchive(result.page)
  }), [run])
  const cancelSearch = useCallback(() => {
    if (pendingSearch.current === sequence.current) { sequence.current++; setLoading(false) }
    pendingSearch.current = undefined
  }, [])
  const latestWindow = async () => {
    const id = ++sequence.current
    setArchive(undefined); setError('')
    if (!error || !refresh) { setLoading(false); return }
    // A genuinely invalidated cursor cannot recover by reusing the stale tail.
    // Ask SessionView for a fresh bounded snapshot; never silently mix contexts.
    setLoading(true)
    try { await refresh() }
    catch (error) { if (alive.current && sequence.current === id) setError(String(error)) }
    finally { if (alive.current && sequence.current === id) setLoading(false) }
  }
  return { messages: currentArchive?.messages ?? latest,
    window, browsing: !!currentArchive, loading, error, load, search, cancelSearch, latest: latestWindow }
}
