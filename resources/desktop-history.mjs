import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { HISTORY_PAGE_COUNT, HISTORY_PAGE_BYTES, HISTORY_MESSAGE_BYTES, HISTORY_CHUNK_CHARS } from '../packages/shared/history.ts'

// A streamed custom message is persisted after its public message_end. Native
// projection rebuilds then replace its event timestamp with the entry timestamp.
// This metadata normalization doesn't move indexes or change readable payloads.
function sameHistoryMessage(a, b) {
  if (a?.role === 'custom' && b?.role === 'custom') return isDeepStrictEqual(
    { ...a, timestamp: undefined }, { ...b, timestamp: undefined },
  )
  return isDeepStrictEqual(a, b)
}

// UI projection only. Never replace agent.state.messages or its model context.
export function createHistoryReader(getMessages, getEntries = () => []) {
  let generation = randomUUID(), previous = [], streams = new Map()
  function current(expected) {
    const messages = getMessages()
    // Native projection rebuilds create fresh custom/summary/context-edit
    // objects. Identity alone is not a history revision; compare changed refs
    // semantically, without serializing or copying large image/text payloads.
    if (previous.length > messages.length || previous.some((message, i) => message !== messages[i] && !sameHistoryMessage(message, messages[i]))) {
      generation = randomUUID()
      streams.clear()
    }
    previous = messages.slice() // references, not a second copy of text/image data
    if (expected !== undefined && expected !== generation) throw new Error('History changed; return to latest messages')
    return messages
  }
  function index(value, max) {
    if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('Invalid history position')
    return value
  }
  function projection(value, messageIndex, budget = HISTORY_MESSAGE_BYTES - 2048) {
    let remaining = budget, deferred = false
    function visit(value, path = [], depth = 0) {
      if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return value
      if (typeof value === 'string') {
        // UTF-16 length is a lower bound on JSON's UTF-8 size. Only stringify
        // strings that could fit; using the worst-case 6x escape expansion as
        // the cutoff incorrectly deferred ordinary 11 KiB tool output.
        if (value.length + 2 <= remaining) {
          const bytes = Buffer.byteLength(JSON.stringify(value))
          if (bytes <= remaining) { remaining -= bytes; return value }
        }
        deferred = true
        const text = value.slice(0, Math.max(0, Math.min(2000, Math.floor(remaining / 6) - 2))) + '…'
        remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(text)))
        return text
      }
      if (typeof value !== 'object') return undefined
      if (value.type === 'image' && typeof value.data === 'string') {
        remaining -= 512
        const data = value.data
        const bytes = Math.max(0, Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0))
        return { type: 'image', mimeType: typeof value.mimeType === 'string' ? value.mimeType.slice(0, 100) : undefined,
          // Draft/tool-execution events aren't readable native history yet.
          // message_end supplies the indexed descriptor; never publish a broken
          // placeholder that can poison the thumbnail before that event arrives.
          ...(messageIndex >= 0 ? { desktopImage: { generation, ref: JSON.stringify([messageIndex, ...path]), bytes } } : {}),
        }
      }
      if (depth > 16 || remaining < 128) { deferred = true; return Array.isArray(value) ? [] : {} }
      const result = Array.isArray(value) ? [] : Object.create(null)
      let count = 0
      for (const key of Object.keys(value)) {
        // Provider replay signatures are not UI content. Do not let opaque
        // reasoning metadata consume the preview budget or mark visible text
        // and tool arguments as truncated. Native messages remain untouched.
        if (path.length === 2 && path[0] === 'content' &&
          ((value.type === 'thinking' && key === 'thinkingSignature') ||
           (value.type === 'text' && key === 'textSignature'))) continue
        if (++count > 256 || remaining < 128) { deferred = true; break }
        if (key.length > 256) { deferred = true; continue }
        remaining -= Buffer.byteLength(JSON.stringify(key)) + 32
        result[key] = visit(value[key], [...path, key], depth + 1)
      }
      return result
    }
    const projected = visit(value)
    return { projected, deferred }
  }
  function message(value, i) {
    const { projected, deferred } = projection(value, i)
    if (deferred && Array.isArray(projected.content)) projected.content = projected.content.map(block => block?.type === 'toolCall' ? { ...block, desktopDeferred: true } : block)
    const result = { ...projected, role: String(value.role).slice(0, 64), timestamp: typeof value.timestamp === 'number' ? value.timestamp : undefined,
      toolCallId: typeof value.toolCallId === 'string' ? value.toolCallId.slice(0, 1600) : undefined,
      toolName: typeof value.toolName === 'string' ? value.toolName.slice(0, 256) : undefined,
      customType: typeof value.customType === 'string' ? value.customType.slice(0, 200) : undefined,
      display: typeof value.display === 'boolean' ? value.display : undefined,
      stopReason: typeof value.stopReason === 'string' ? value.stopReason.slice(0, 64) : undefined,
      desktopId: `${generation}:${i}`, desktopIndex: i, desktopDeferred: deferred || undefined }
    // A hard wire check also covers unusual nesting/escaped keys and many image
    // descriptors. A single message must never defeat the page's byte budget.
    if (Buffer.byteLength(JSON.stringify(result)) > HISTORY_MESSAGE_BYTES) return {
      role: result.role, timestamp: result.timestamp, toolCallId: result.toolCallId,
      toolName: result.toolName, display: result.display, customType: result.customType,
      content: [{ type: 'text', text: '[Large message — expand full details below]' }],
      desktopId: result.desktopId, desktopIndex: i, desktopDeferred: true,
    }
    return result
  }
  function page(args = {}) {
    const messages = current(args.generation), total = messages.length
    let start, end, backwards = args.after === undefined && args.around === undefined
    if (args.before !== undefined && (args.after !== undefined || args.around !== undefined)) throw new Error('Invalid history range')
    if (backwards) { end = args.before === undefined ? total : index(args.before, total); start = end }
    else { start = args.around !== undefined ? Math.max(0, index(args.around, Math.max(0, total - 1)) - 8) : index(args.after, total); end = start }
    const rows = []
    let bytes = 1024
    while (rows.length < HISTORY_PAGE_COUNT && (backwards ? start > 0 : end < total)) {
      const i = backwards ? start - 1 : end
      const row = message(messages[i], i), size = Buffer.byteLength(JSON.stringify(row)) + 1
      if (rows.length && bytes + size > HISTORY_PAGE_BYTES) break
      bytes += size
      if (backwards) { rows.unshift(row); start-- } else { rows.push(row); end++ }
    }
    const first = messages.find(message => message.role === 'user')?.content
    const firstUserText = (typeof first === 'string' ? first : first?.find(block => block?.type === 'text')?.text || '').slice(0, 80)
    return { generation, start, end, total, messages: rows, firstUserText }
  }
  function image(args) {
    const messages = current(args.generation)
    if (typeof args.ref !== 'string' || args.ref.length > 2048) throw new Error('Invalid history image')
    const path = JSON.parse(args.ref)
    if (!Array.isArray(path) || path.length < 2 || path.length > 20) throw new Error('Invalid history image')
    let value = messages[index(path[0], messages.length - 1)]
    for (const key of path.slice(1)) {
      if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key) || !Object.hasOwn(value || {}, key)) throw new Error('Invalid history image')
      value = value[key]
    }
    if (value?.type !== 'image' || typeof value.data !== 'string') throw new Error('History image unavailable')
    const offset = index(args.offset ?? 0, value.data.length)
    return { data: value.data.slice(offset, offset + HISTORY_CHUNK_CHARS), total: value.data.length, mimeType: value.mimeType }
  }
  // Bounded JSON inspector: escape long strings in segments, never stringify a whole image/history.
  function* json(value) {
    if (value === undefined) { yield 'null'; return }
    if (typeof value === 'string') {
      yield '"'
      for (let i = 0; i < value.length;) {
        let end = Math.min(value.length, i + 4096)
        if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--
        yield JSON.stringify(value.slice(i, end)).slice(1, -1)
        i = end
      }
      yield '"'; return
    }
    if (value === null || typeof value !== 'object') { yield JSON.stringify(value); return }
    if (value.type === 'image' && typeof value.data === 'string') {
      yield JSON.stringify({ type: 'image', mimeType: value.mimeType, data: '[Image bytes loaded separately]' }); return
    }
    const array = Array.isArray(value)
    yield array ? '[' : '{'
    let first = true
    for (const key of Object.keys(value)) {
      if (value[key] === undefined && !array) continue
      if (!first) yield ','
      first = false
      if (!array) { yield JSON.stringify(key); yield ':' }
      yield* json(value[key])
    }
    yield array ? ']' : '}'
  }
  function content(args) {
    const messages = current(args.generation)
    const i = index(args.index, messages.length - 1)
    let stream
    if (args.cursor) {
      stream = streams.get(args.cursor)
      streams.delete(args.cursor)
      if (!stream || (stream.message !== messages[i] && !sameHistoryMessage(stream.message, messages[i])) || Date.now() - stream.at > 15 * 60_000) throw new Error('Content page expired; reopen details')
    } else stream = { message: messages[i], iterator: json(messages[i]), rest: '', at: Date.now() }
    let text = '', done = false
    while (text.length < HISTORY_CHUNK_CHARS) {
      if (!stream.rest) {
        const next = stream.iterator.next()
        if (next.done) { done = true; break }
        stream.rest = next.value
      }
      const take = Math.min(stream.rest.length, HISTORY_CHUNK_CHARS - text.length)
      text += stream.rest.slice(0, take)
      stream.rest = stream.rest.slice(take)
    }
    let cursor
    if (!done) {
      cursor = randomUUID(); stream.at = Date.now()
      while (streams.size >= 2) streams.delete(streams.keys().next().value)
      streams.set(cursor, stream)
    }
    return { text, cursor }
  }
  function searchable(message) {
    // Same visible-message scope as the conversation finder; no base64/tool args.
    if (typeof message.content === 'string') return message.content
    return (message.content || []).filter(block => block.type === 'text').map(block => block.text || '').join('\n')
  }
  function search(args) {
    const messages = current(args.generation), total = messages.length
    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
    if ((!query && !args.requestId) || query.length > 1000 || (args.requestId && (typeof args.requestId !== 'string' || args.requestId.length > 200))) throw new Error('Invalid history search')
    const direction = args.direction === -1 ? -1 : 1
    const from = args.from === undefined ? (direction > 0 ? -1 : total) : args.from
    if (!Number.isSafeInteger(from) || from < -1 || from > total) throw new Error('Invalid history search position')
    const snippet = typeof args.snippet === 'string' ? args.snippet.slice(0, 2000).toLowerCase() : ''
    let best = -1, score = -1
    for (let n = 1; n <= total; n++) {
      const position = from === -1 && direction < 0 ? total : from
      const i = ((position + direction * n) % total + total) % total
      const m = messages[i]
      if (args.requestId) {
        if (m.role === 'custom' && m.customType === 'subagent_supervisor_request' && (m.details?.requestId ?? m.details?.id) === args.requestId)
          return { index: i, page: page({ generation, around: i }) }
        continue
      }
      if (!['user', 'assistant'].includes(m.role) || m.display === false) continue
      const text = searchable(m).toLowerCase()
      const at = text.indexOf(query)
      if (at < 0) continue
      if (!snippet) return { index: i, page: page({ generation, around: i }), snippet: searchable(m).slice(Math.max(0, at - 80), at + query.length + 120) }
      const p = snippet.indexOf(query)
      let l = 0, r = query.length
      while (l < at && l < p && text[at-l-1] === snippet[p-l-1]) l++
      while (at+r < text.length && p+r < snippet.length && text[at+r] === snippet[p+r]) r++
      if (l+r > score) { best = i; score = l+r }
    }
    return best < 0 ? { index: -1 } : { index: best, page: page({ generation, around: best }) }
  }
  function event(event) {
    const messages = current()
    if (event.type === 'message_update') {
      // Native toJsonEvent requires partial for toolcall_start; otherwise drops it.
      const delta = event.assistantMessageEvent
      return { ...event, message: { role: 'assistant', usage: event.message.usage },
        assistantMessageEvent: { ...projection({ ...delta, partial: undefined }, -1).projected,
          ...(delta.type === 'toolcall_start' ? { partial: { content: { [delta.contentIndex]: {
            type: 'toolCall', id: delta.partial.content[delta.contentIndex]?.id, name: delta.partial.content[delta.contentIndex]?.name,
          } } } } : {}) } }
    }
    if (event.type === 'message_start' || event.type === 'message_end') {
      let i = messages.lastIndexOf(event.message)
      if (i < 0 && event.type === 'message_end' && event.message.role === 'custom') {
        // Direct native sendMessage persists/reprojects before emitting the
        // original custom object. The canonical tail has a persistence-assigned
        // timestamp; don't mistake this finalized event for an unreadable draft.
        const tail = messages.at(-1)
        if (tail?.role === 'custom' && sameHistoryMessage(tail, event.message)) i = messages.length - 1
      }
      // Keep start/end timestamps paired. A custom persistence timestamp can
      // differ from its emitted timestamp; only its readable index is adopted.
      const projected = message(event.message, i)
      if (i < 0) projected.desktopIndex = undefined // draft is not yet a readable history entry
      return { ...event, message: projected }
    }
    return projection(event, -1, HISTORY_MESSAGE_BYTES * 2).projected
  }
  function tree(args = {}) {
    current(args.generation)
    const entries = getEntries(), offset = index(args.offset ?? 0, entries.length)
    const byId = new Map(entries.map(entry => [entry.id, entry]))
    const rows = entries.slice(offset, offset + 96).map(entry => {
      let parent = entry.parentId, depth = 0
      while (parent && depth < 24) { depth++; parent = byId.get(parent)?.parentId }
      return { entry: { id: entry.id, type: entry.type, message: entry.message ? {
        role: entry.message.role, content: searchable(entry.message).slice(0, 100),
      } : undefined }, depth }
    })
    return { tree: rows, offset, next: offset + rows.length < entries.length ? offset + rows.length : undefined, total: entries.length, generation }
  }
  function requests(args = {}) {
    const messages = current()
    if (!Array.isArray(args.agents) || args.agents.length > 128) throw new Error('Invalid request lookup')
    const result = Object.create(null)
    for (const agent of args.agents) {
      if (typeof agent?.id !== 'string' || agent.id.length > 1600 || typeof agent.name !== 'string' || agent.name.length > 240) continue
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i], d = m.details, id = d?.requestId ?? d?.id
        if (m.role !== 'custom' || m.customType !== 'subagent_supervisor_request' || m.display === false || !d?.expectsReply || typeof id !== 'string' || id.length > 200) continue
        if (agent.id === `foreground:${d.runId}:${d.childIndex}` || (agent.id === `async:${d.runId}` && d.childIndex === 0 && agent.name === d.agent)) {
          result[agent.id] = id; break
        }
      }
    }
    return result
  }
  return { page, image, content, search, event, tree, requests }
}

/** The private channel is read-only; ordinary native RPC/model execution is unchanged. */
export function historyRpcRuntime(runtime) {
  let session, reader, facade, ready = false
  const getSession = () => {
    if (session === runtime.session) return facade
    session = runtime.session
    const actual = session
    reader = createHistoryReader(() => actual.messages, () => actual.sessionManager.getEntries())
    const history = reader
    facade = new Proxy(actual, { get(target, key) {
      if (key === 'subscribe') return listener => {
        const unsubscribe = target.subscribe(event => listener(history.event(event)))
        // Native RPC subscribes only after awaiting bindExtensions/session_start.
        // Earlier reads can race startup appends and return an obsolete snapshot.
        if (!ready && process.connected) {
          ready = true
          process.send({ type: 'desktop_history_ready' }, () => {})
        }
        return unsubscribe
      }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    return facade
  }
  process.on('message', request => {
    const method = { desktop_history_page: 'page', desktop_history_image: 'image', desktop_history_content: 'content', desktop_history_search: 'search', desktop_history_tree: 'tree', desktop_history_requests: 'requests' }[request?.type]
    if (!method || !process.connected) return
    try {
      getSession()
      process.send({ type: request.type, id: request.id, data: reader[method](request) }, () => {})
    } catch (error) { process.send({ type: request.type, id: request.id, error: error.message }, () => {}) }
  })
  return new Proxy(runtime, { get(target, key) {
    if (key === 'session') return getSession()
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  } })
}
