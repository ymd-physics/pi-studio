// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Conversation } from './Conversation'
import { MarkdownOrigin } from './MarkdownLinks'
import { UserAttachments } from './ImageSurfaces'
import { DeferredMessage } from './DeferredMessage'
import type { HistoryPage } from '../../../../packages/shared/history'
vi.mock('./Markdown', () => ({ Markdown: ({ text }: { text: string }) => <div>{text}</div> }))
afterEach(() => { cleanup(); delete (window as any).desktop })
const page = (start: number, end: number): HistoryPage => ({ generation: 'g', start, end, total: 300,
  messages: Array.from({ length: end - start }, (_, n) => ({ role: 'user', desktopId: `g:${start+n}`, desktopIndex: start+n, timestamp: start+n, content: `message ${start+n}` })),
})
it('loads old messages only on demand, retains a bounded browsing window and returns to the live tail', async () => {
  const latest = page(252, 300)
  const command = vi.fn(async (_type, args) => page(Math.max(0, args.before - 48), args.before))
  ;(window as any).desktop = { command }
  const view = render(<Conversation messages={latest.messages} history={latest} handle="h" busy={false} />)
  expect(command).not.toHaveBeenCalled()
  for (let n = 0; n < 5; n++) {
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier history' }))
    await waitFor(() => expect(command).toHaveBeenCalledTimes(n+1))
    await waitFor(() => expect(screen.queryByText('Loading history…')).toBeNull())
  }
  expect(screen.getByText('message 12')).toBeTruthy()
  expect(screen.queryByText('message 299')).toBeNull()
  expect(screen.getAllByText(/^message \d+$/).length).toBeLessThanOrEqual(192)
  const next = page(253, 301)
  view.rerender(<Conversation messages={next.messages} history={next} handle="h" busy={false} />)
  expect(screen.queryByText('message 300')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Return to latest' }))
  expect(screen.getByText('message 300')).toBeTruthy()
  expect(screen.queryByText('message 12')).toBeNull()
})
it('searches native history outside the loaded page instead of silently finding only resident messages', async () => {
  const old = page(0, 48)
  old.messages[3].content = 'Old Needle'
  const command = vi.fn(async () => ({ index: 3, page: old }))
  ;(window as any).desktop = { command }
  render(<Conversation messages={page(252,300).messages} history={page(252,300)} handle="h" busy={false} />)
  fireEvent.keyDown(window, { key: 'f', metaKey: true })
  fireEvent.change(screen.getByRole('textbox', { name: 'Find in conversation' }), { target: { value: 'needle' } })
  expect(await screen.findByText('Old Needle')).toBeTruthy()
  expect(command).toHaveBeenCalledWith('desktop_history_search', expect.objectContaining({ query: 'needle', generation: 'g' }), 'h')
  expect(screen.getByText('Message 4 of 300')).toBeTruthy()
})
it('offers an authoritative refresh after a stale first-page cursor instead of returning to the same stale tail', async () => {
  const old = page(252, 300), fresh = { ...page(150, 198), generation: 'new', total: 198 }
  const command = vi.fn().mockRejectedValueOnce(new Error('History changed; return to latest messages'))
    .mockResolvedValueOnce({ ...page(102, 150), generation: 'new', total: 198 })
  ;(window as any).desktop = { command }
  const refresh = vi.fn(async () => {})
  const view = render(<Conversation messages={old.messages} history={old} handle="h" busy={false} onRefreshHistory={refresh} />)
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier history' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Error: History changed; return to latest messages')
  fireEvent.click(screen.getByRole('button', { name: 'Return to latest' }))
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  view.rerender(<Conversation messages={fresh.messages} history={fresh} handle="h" busy={false} onRefreshHistory={refresh} />)
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier history' }))
  expect(await screen.findByText('message 102')).toBeTruthy()
  expect(command).toHaveBeenLastCalledWith('desktop_history_page', { before: 150, generation: 'new' }, 'h')
})

it.each(['close', 'clear'])('ignores a late remote search result after %s', async action => {
  const latest = page(252, 300), old = page(0, 48)
  old.messages[3].content = 'Old needle'
  let finish!: (value: unknown) => void
  const command = vi.fn(() => new Promise(resolve => { finish = resolve }))
  ;(window as any).desktop = { command }
  render(<Conversation messages={latest.messages} history={latest} handle="h" busy={false} />)
  fireEvent.keyDown(window, { key: 'f', metaKey: true })
  const input = screen.getByRole('textbox', { name: 'Find in conversation' })
  fireEvent.change(input, { target: { value: 'needle' } })
  await waitFor(() => expect(command).toHaveBeenCalledTimes(1))
  if (action === 'close') fireEvent.click(screen.getByRole('button', { name: 'Close search' }))
  else fireEvent.change(input, { target: { value: '' } })
  await act(async () => finish({ index: 3, page: old }))
  expect(screen.queryByText('Old needle')).toBeNull()
  expect(screen.getByText('message 299')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Return to latest' })).toBeNull()
})

it('fetches only a thumbnail when an image becomes visible, then original bytes on explicit open', async () => {
  const image = { ref: '[1,"content","0"]', generation: 'g', bytes: 1000 }
  const command = vi.fn(async type => type === 'desktop_history_thumbnail'
    ? { dataUrl: 'data:image/jpeg;base64,thumb', width: 10, height: 10 } : 'data:image/png;base64,original')
  const open = vi.fn()
  ;(window as any).desktop = { command, imageThumbnail: vi.fn() }
  render(<MarkdownOrigin.Provider value={{ handle: 'h' }}><UserAttachments images={[{
    key: 'img', block: { type: 'image', mimeType: 'image/png', desktopImage: image }, name: 'Image 1', index: 0, total: 1,
  }]} files={[]} handle="h" onOpen={open} /></MarkdownOrigin.Provider>)
  const button = await screen.findByRole('button', { name: 'Open Image 1' })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  expect(command).toHaveBeenCalledTimes(1)
  expect(command).toHaveBeenLastCalledWith('desktop_history_thumbnail', expect.objectContaining({ image }), 'h')
  fireEvent.click(button)
  await waitFor(() => expect(open).toHaveBeenCalledWith(expect.objectContaining({ src: 'data:image/png;base64,original' })))
  expect(window.desktop.imageThumbnail).not.toHaveBeenCalled()
})
it('keeps large tool results in their disclosure without splitting the tool group', async () => {
  const command = vi.fn(async () => ({ text: 'full native output' }))
  ;(window as any).desktop = { command }
  const messages = [
    { role: 'assistant', timestamp: 1, content: [{ type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'large.txt' } }] },
    { role: 'toolResult', toolCallId: 'a', desktopId: 'g:1', desktopIndex: 1, desktopDeferred: true, content: 'bounded output preview' },
    { role: 'assistant', timestamp: 2, content: [{ type: 'toolCall', id: 'b', name: 'read', arguments: { path: 'next.txt' } }] },
    { role: 'toolResult', toolCallId: 'b', content: 'done' },
  ]
  const view = render(<MarkdownOrigin.Provider value={{ handle: 'h' }}><Conversation messages={messages} busy={false} /></MarkdownOrigin.Provider>)
  expect(screen.queryByText('Large message preview · view full details')).toBeNull()
  expect(view.container.querySelectorAll('.tool-group')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '2 tool calls' }))
  fireEvent.click(screen.getByRole('button', { name: /large.txt succeeded/ }))
  expect(screen.getByText('bounded output preview').closest('.tool-output')).toBeTruthy()
  const details = screen.getByText('Large message preview · view full details').closest('details')!
  expect(details.closest('.tool-output')).toBeTruthy()
  expect(command).not.toHaveBeenCalled()
  details.open = true
  fireEvent(details, new Event('toggle'))
  expect(await screen.findByText('full native output')).toBeTruthy()
  expect(command).toHaveBeenCalledWith('desktop_history_content', { generation: 'g', index: 1, cursor: undefined }, 'h')
})
it('keeps oversized arguments and thinking details inside their original disclosures', () => {
  const messages = [
    { role: 'assistant', timestamp: 1, desktopId: 'g:0', desktopIndex: 0, desktopDeferred: true, content: [
      { type: 'thinking', thinking: 'bounded reasoning' },
      { type: 'toolCall', id: 'a', name: 'write', arguments: { path: 'large.txt', content: 'partial' }, desktopDeferred: true },
    ] },
    { role: 'toolResult', toolCallId: 'a', content: 'done' },
  ]
  render(<Conversation messages={messages} busy={false} />)
  expect(screen.queryByText('Large message preview · view full details')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '1 tool call' }))
  fireEvent.click(screen.getByRole('button', { name: /large.txt succeeded/ }))
  expect(screen.queryByText(/^Written/)).toBeNull()
  expect(screen.getByText('Large message preview · view full details').closest('.tool-output')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Thought' }))
  expect(screen.getAllByText('Large message preview · view full details')).toHaveLength(2)
  expect(screen.getByText('bounded reasoning').closest('.process-content')?.querySelector('.history-details')).toBeTruthy()
})
it('keeps page-boundary outputs folded and reunites them with their real calls after loading earlier history', async () => {
  const latest: HistoryPage = { generation: 'g', start: 48, end: 50, total: 50, messages: [
    { role: 'toolResult', toolCallId: 'a', toolName: 'read', desktopId: 'g:48', desktopIndex: 48, content: '{"private":"file output"}' },
    { role: 'assistant', timestamp: 49, desktopId: 'g:49', desktopIndex: 49, content: 'Final reply' },
  ] }
  const earlier = page(0, 48)
  earlier.total = 50
  earlier.messages[47] = { role: 'assistant', timestamp: 47, desktopId: 'g:47', desktopIndex: 47, content: [
    { type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'package.json' } },
  ] }
  const command = vi.fn(async () => earlier)
  ;(window as any).desktop = { command }
  const view = render(<Conversation messages={latest.messages} history={latest} handle="h" busy={false} />)
  expect(screen.queryByText('{"private":"file output"}')).toBeNull()
  expect(screen.queryByText('Tool call is in earlier history')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '1 tool call' }))
  fireEvent.click(screen.getByRole('button', { name: /^read succeeded$/ }))
  expect(screen.getByText('{"private":"file output"}').closest('pre')).toBeTruthy()
  expect(screen.getByText('Tool call is in earlier history').closest('.tool-output')).toBeTruthy()
  expect(screen.queryByText('Arguments')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier history' }))
  expect(await screen.findByText('package.json')).toBeTruthy()
  expect(screen.queryByText('Tool call is in earlier history')).toBeNull()
  expect(view.container.querySelectorAll('.tool-group')).toHaveLength(1)
  expect(screen.getByText('{"private":"file output"}').closest('.tool-output')).toBeTruthy()
})
it('drops pending details from a replaced history reference even when its disclosure component is reused', async () => {
  let finish!: (value: unknown) => void
  const command = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ text: 'current details' })
  ;(window as any).desktop = { command }
  const message = { role: 'toolResult', desktopId: 'old:1', desktopIndex: 1, desktopDeferred: true }
  const content = (value: typeof message) => <MarkdownOrigin.Provider value={{ handle: 'h' }}><DeferredMessage message={value} /></MarkdownOrigin.Provider>
  const view = render(content(message))
  const old = view.container.querySelector('details')!
  old.open = true; fireEvent(old, new Event('toggle'))
  view.rerender(content({ ...message, desktopId: 'new:2', desktopIndex: 2 }))
  await act(async () => finish({ text: 'obsolete details', cursor: 'obsolete cursor' }))
  expect(screen.queryByText('obsolete details')).toBeNull()
  const current = view.container.querySelector('details')!
  expect(current.open).toBe(false)
  current.open = true; fireEvent(current, new Event('toggle'))
  expect(await screen.findByText('current details')).toBeTruthy()
  expect(command).toHaveBeenLastCalledWith('desktop_history_content', { generation: 'new', index: 2, cursor: undefined }, 'h')
})

it('large content stays unloaded until expanded and keeps only one chunk', async () => {
  const command = vi.fn(async (_type, args) => args.cursor ? { text: 'second' } : { text: 'first', cursor: 'next' })
  ;(window as any).desktop = { command }
  render(<MarkdownOrigin.Provider value={{ handle: 'h' }}><DeferredMessage message={{ role: 'user', desktopId: 'g:1', desktopIndex: 1, desktopDeferred: true }} /></MarkdownOrigin.Provider>)
  expect(command).not.toHaveBeenCalled()
  const details = screen.getByText('Large message preview · view full details').closest('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
  expect(await screen.findByText('first')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next content page' }))
  expect(await screen.findByText('second')).toBeTruthy()
  expect(screen.queryByText('first')).toBeNull()
})
