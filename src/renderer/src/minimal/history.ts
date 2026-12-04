import type { Message } from '../../../../packages/shared/desktop'
import { HISTORY_CACHE_BYTES, HISTORY_CACHE_COUNT, HISTORY_MESSAGE_BYTES, type HistoryPage } from '../../../../packages/shared/history'

const encoder = new TextEncoder()
export const messageBytes = (message: Message) => encoder.encode(JSON.stringify(message)).byteLength

/** Keep one contiguous history window; evict the end furthest from navigation. */
export function mergeHistory(current: HistoryPage, page: HistoryPage, direction: 'older' | 'newer'): HistoryPage {
  if (current.generation !== page.generation || (direction === 'older' ? page.end !== current.start : page.start !== current.end)) return page
  const messages = direction === 'older' ? [...page.messages, ...current.messages] : [...current.messages, ...page.messages]
  let start = Math.min(page.start, current.start), end = Math.max(page.end, current.end)
  let bytes = messages.reduce((n, message) => n + messageBytes(message), 0)
  while (messages.length > 1 && (messages.length > HISTORY_CACHE_COUNT || bytes > HISTORY_CACHE_BYTES)) {
    const removed = direction === 'older' ? messages.pop()! : messages.shift()!
    bytes -= messageBytes(removed)
    if (direction === 'older') end--; else start++
  }
  return { generation: page.generation, start, end, total: page.total, messages }
}

/** Adopt a bounded snapshot atomically, retaining only newer events from its context. */
export function reconcileHistorySnapshot(page: HistoryPage, live: Message[]): Message[] {
  const current = live.filter(message => message.desktopId?.startsWith(`${page.generation}:`))
  const indexed = new Map(current.filter(message => message.desktopIndex !== undefined).map(message => [message.desktopIndex, message]))
  const messages = page.messages.map(message => indexed.get(message.desktopIndex) ?? message)
  for (const message of current) {
    if (message.desktopIndex !== undefined) {
      if (message.desktopIndex >= page.end) messages.push(message)
    } else if (!page.messages.some(saved => saved.role === message.role && saved.timestamp === message.timestamp && saved.toolCallId === message.toolCallId)) {
      // A draft may have finalized in the snapshot already; never replace that
      // indexed result with the older partial. Otherwise preserve its new deltas.
      messages.push(message)
    }
  }
  return boundLiveMessages(messages)
}

/** Streaming deltas must not grow an unbounded second transcript between snapshots. */
export function boundLiveMessages(messages: Message[]): Message[] {
  const bounded = messages.slice(-HISTORY_CACHE_COUNT)
  let bytes = 0, start = bounded.length - 1
  for (; start >= 0; start--) {
    const message = bounded[start]
    let size = messageBytes(message)
    if (size > HISTORY_MESSAGE_BYTES * 2) {
      // Final message_end supplies a native content reference. Until then retain an
      // explicitly marked preview, not megabytes of cumulative text/tool deltas.
      const content = typeof message.content === 'string' ? message.content.slice(0, 16000)
        : message.content?.slice(0, 64).map(block => ({ ...block,
          ...(block.text ? { text: block.text.slice(0, 8000) } : {}),
          ...(block.thinking ? { thinking: block.thinking.slice(0, 8000) } : {}),
          ...(block.arguments ? { arguments: { preview: JSON.stringify(block.arguments).slice(0, 8000) } } : {}),
          ...(block.type === 'toolCall' ? { desktopDeferred: true } : {}),
        }))
      bounded[start] = { ...message, content, desktopDeferred: true }
      size = messageBytes(bounded[start])
    }
    if (bytes + size > HISTORY_CACHE_BYTES && start < bounded.length - 1) break
    bytes += size
  }
  return bounded.slice(start + 1)
}
