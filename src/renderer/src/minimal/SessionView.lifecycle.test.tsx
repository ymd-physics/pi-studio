// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionView } from './SessionView'
import { draftKey, readDraft, storeDraft } from './session-drafts'
import type { PiRecord, Snapshot } from '../../../../packages/shared/desktop'
const conversation = vi.hoisted(() => vi.fn((_props: any) => null))
vi.mock('./Conversation', () => ({ Conversation: conversation }))
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); conversation.mockClear() })
const initial: Snapshot = {
  handle: 'A',
  workspace: '/test',
  state: { sessionFile: '/A.jsonl' },
  messages: [],
  commands: [],
  models: [],
  levels: [],
}
const common = {
  initial,
  visible: true,
  preferences: { workspaces: [], theme: 'light' as const, enterToSend: true },
  toggleSidebar: vi.fn(),
  toggleFiles: vi.fn(),
  filesOpen: false,
  navigate: vi.fn(),
  changed: vi.fn(),
}
it('reconciles a new-generation snapshot with newer streaming messages without retaining old indexed rows', async () => {
  let emit!: (r: PiRecord) => void, resolve!: (s: Snapshot) => void
  const old = { ...initial, history: { generation: 'old', start: 50, end: 51, total: 51 }, messages: [
    { role: 'user', timestamp: 1, desktopId: 'old:50', desktopIndex: 50, content: 'Old context' },
  ] }
  window.desktop = { onEvent: (fn: any) => { emit = fn; return () => {} }, command: vi.fn(async () => ({})),
    snapshot: vi.fn(() => new Promise(r => { resolve = r })) } as any
  render(<SessionView {...common} initial={old} />)
  act(() => emit({ type: 'compaction_end', desktopSession: 'A' }))
  act(() => emit({ type: 'message_start', desktopSession: 'A', message: {
    role: 'assistant', timestamp: 3, desktopId: 'new:-1', content: 'New live text', stopReason: 'pending',
  } }))
  await act(async () => resolve({ ...initial, history: { generation: 'new', start: 0, end: 1, total: 1 }, messages: [
    { role: 'compactionSummary', timestamp: 2, desktopId: 'new:0', desktopIndex: 0, summary: 'New checkpoint' },
  ] }))
  const props = conversation.mock.calls.at(-1)![0]
  expect(props.history.generation).toBe('new')
  expect(props.messages.map((m: any) => m.desktopId)).toEqual(['new:0', 'new:-1'])
  expect(props.messages.at(-1).content).toBe('New live text')
})

it('restores fork text in the destination draft even when snapshot and text updates are batched', async () => {
  const branch = { ...initial, state: { sessionFile: '/branch.jsonl' } }
  const sourceKey = draftKey(initial.workspace, initial.state.sessionFile)
  const branchKey = draftKey(branch.workspace, branch.state.sessionFile)
  storeDraft(sourceKey, 'Unsent source draft')
  const command = vi.fn(async (type: string) => type === 'get_fork_messages'
    ? { messages: [{ entryId: 'user-1', text: 'Original question' }] }
    : type === 'fork' ? { text: 'Original question', cancelled: false } : {})
  window.desktop = { onEvent: () => () => {}, command, snapshot: vi.fn(async () => branch) } as any
  const view = render(<SessionView {...common} action={{ handle: 'A', name: 'fork', sequence: 1 }} />)
  const fork = await screen.findByRole('button', { name: 'Original question' })
  await act(async () => { fireEvent.click(fork) })
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message Pi' })).toHaveProperty('value', 'Original question'))
  expect(readDraft(sourceKey)).toBe('Unsent source draft')
  await waitFor(() => expect(readDraft(branchKey)).toBe('Original question'))
  expect(command).toHaveBeenCalledWith('fork', { entryId: 'user-1' }, 'A')
  expect(command.mock.calls.some(([type]) => type === 'prompt')).toBe(false)
  view.unmount()
  render(<SessionView {...common} initial={branch} />)
  expect(screen.getByRole('textbox', { name: 'Message Pi' })).toHaveProperty('value', 'Original question')
})
it.each(['cancelled', 'failed'])('preserves the source draft when native fork is %s', async outcome => {
  const sourceKey = draftKey(initial.workspace, initial.state.sessionFile)
  storeDraft(sourceKey, 'Keep source draft')
  const command = vi.fn(async (type: string) => {
    if (type === 'get_fork_messages') return { messages: [{ entryId: 'user-1', text: 'Original question' }] }
    if (type === 'fork') {
      if (outcome === 'failed') throw new Error('Fork rejected')
      return { text: 'Original question', cancelled: true }
    }
    return {}
  })
  window.desktop = { onEvent: () => () => {}, command, snapshot: vi.fn(async () => initial) } as any
  render(<SessionView {...common} action={{ handle: 'A', name: 'fork', sequence: 1 }} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Original question' }))
  await waitFor(() => expect(command).toHaveBeenCalledWith('fork', { entryId: 'user-1' }, 'A'))
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message Pi' })).not.toHaveProperty('disabled', true))
  expect(screen.getByRole('textbox', { name: 'Message Pi' })).toHaveProperty('value', 'Keep source draft')
  expect(readDraft(sourceKey)).toBe('Keep source draft')
})
it('restores a clone-owned draft without erasing it on later snapshots or changing the source draft', async () => {
  let emit!: (r: PiRecord) => void
  const clone = { ...initial, state: { sessionFile: '/clone.jsonl' } }
  storeDraft(draftKey(initial.workspace, initial.state.sessionFile), 'Source draft')
  storeDraft(draftKey(clone.workspace, clone.state.sessionFile), 'Clone draft')
  const snapshot = vi.fn(async () => clone)
  window.desktop = { onEvent: (fn: any) => { emit = fn; return () => {} }, command: vi.fn(async () => ({})), snapshot } as any
  render(<SessionView {...common} action={{ handle: 'A', name: 'clone', sequence: 1 }} />)
  const input = screen.getByRole('textbox', { name: 'Message Pi' })
  await waitFor(() => expect(input).toHaveProperty('value', 'Clone draft'))
  fireEvent.change(input, { target: { value: 'Edited clone draft' } })
  const reads = snapshot.mock.calls.length
  await act(async () => emit({ type: 'agent_settled', desktopSession: 'A' }))
  await waitFor(() => expect(snapshot.mock.calls.length).toBeGreaterThan(reads))
  expect(input).toHaveProperty('value', 'Edited clone draft')
  expect(readDraft(draftKey(initial.workspace, initial.state.sessionFile))).toBe('Source draft')
})
it('keeps a replacement-process permission dialog received before clone finishes', async () => {
  let emit!: (r: PiRecord) => void
  const request = {
    type: 'extension_ui_request',
    desktopSession: 'A',
    method: 'confirm',
    id: 'new-dialog',
    title: 'New session permission',
  }
  window.desktop = {
    onEvent: (fn: any) => {
      emit = fn
      return () => {}
    },
    command: vi.fn(async () => {
      emit(request)
      return {}
    }),
    snapshot: vi.fn(async () => ({
      ...initial,
      state: { sessionFile: '/clone.jsonl', isStreaming: true },
      ui: [request],
    })),
    respond: vi.fn(async () => {}),
  } as any
  render(<SessionView {...common} action={{ handle: 'A', name: 'clone', sequence: 1 }} />)
  await expect(screen.findByRole('dialog', { name: 'New session permission' })).resolves.toBeTruthy()
  await waitFor(() => expect(common.changed).toHaveBeenCalled())
  expect(screen.getByRole('dialog', { name: 'New session permission' })).toBeTruthy()
})
it('does not let an older snapshot erase a newly arrived request', async () => {
  let emit!: (r: PiRecord) => void
  let resolve!: (s: Snapshot) => void
  window.desktop = {
    onEvent: (fn: any) => {
      emit = fn
      return () => {}
    },
    command: vi.fn(async () => ({})),
    snapshot: vi.fn(
      async () =>
        new Promise((r) => {
          resolve = r
        }),
    ),
    respond: vi.fn(async () => {}),
  } as any
  render(<SessionView {...common} />)
  act(() => emit({ type: 'agent_settled', desktopSession: 'A' }))
  act(() =>
    emit({
      type: 'extension_ui_request',
      desktopSession: 'A',
      id: 'latest',
      method: 'confirm',
      title: 'Must survive',
    }),
  )
  expect(screen.getByRole('dialog', { name: 'Must survive' })).toBeTruthy()
  await act(async () => resolve({ ...initial, ui: [] }))
  expect(screen.getByRole('dialog', { name: 'Must survive' })).toBeTruthy()
})
it('does not discard a request arriving during reload discovery if reload is rejected', async () => {
  let emit!: (r: PiRecord) => void
  let resolve!: (r: any) => void
  window.desktop = {
    onEvent: (fn: any) => {
      emit = fn
      return () => {}
    },
    command: vi.fn(
      async () =>
        new Promise((r) => {
          resolve = r
        }),
    ),
    reload: vi.fn(async () => {
      throw new Error('Stop current operation')
    }),
    respond: vi.fn(async () => {}),
  } as any
  render(<SessionView {...common} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '/reload' } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  await act(async () => {
    emit({
      type: 'extension_ui_request',
      desktopSession: 'A',
      id: 'pending',
      method: 'confirm',
      title: 'Still needed',
    })
    resolve({ commands: [] })
  })
  await waitFor(() => expect(window.desktop.reload).toHaveBeenCalledWith('A'))
  expect(screen.getByRole('dialog', { name: 'Still needed' })).toBeTruthy()
})
