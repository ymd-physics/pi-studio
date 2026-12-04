// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TerminalInfo, TerminalOutputPacket, TerminalTransport } from '../../../../packages/shared/terminal'
import { LanguageContext } from './language'
import { TerminalView, type TerminalViewProps } from './TerminalView'

const mocks = vi.hoisted(() => ({ instances: [] as any[], fits: 0 }))
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  options: any = {}; cols = 80; rows = 24; data: (s: string) => void = () => {}; writes: Array<() => void> = []
  dispose = vi.fn(); clear = vi.fn(); focus = vi.fn(); paste = vi.fn(); selectAll = vi.fn(); getSelection = vi.fn(() => '')
  keyHandler: (event: KeyboardEvent) => boolean = () => true
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { this.keyHandler = handler }
  loadAddon() {} open() {} onData(fn: (s: string) => void) { this.data = fn }
  write(_data: string, cb: () => void) { this.writes.push(cb) }
  constructor(options: any) { this.options = options; mocks.instances.push(this) }
} }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() { mocks.fits++ } } }))
let listener: (packet: TerminalOutputPacket) => void
const unsubscribe = vi.fn()
function setup(overrides: Partial<TerminalViewProps> = {}, language: 'en' | 'zh-CN' = 'en') {
  const info: TerminalInfo = { id: 'one', name: 'Shell', workspace: '/', cwd: '/', shell: 'zsh', state: 'ready' }
  const transport: TerminalTransport = {
    attach: vi.fn(async () => {}), acknowledge: vi.fn(async () => {}), resize: vi.fn(async () => {}), write: vi.fn(async () => {}),
    onOutput: vi.fn(fn => { listener = fn; return unsubscribe }), copyText: vi.fn(async () => {}), pasteText: vi.fn(async () => ''),
  }
  const props: TerminalViewProps = { info, visible: true, transport, onFontSizeChange: vi.fn(), toggleSidebar: vi.fn(), onClose: vi.fn(), ...overrides }
  return { props, transport, view: render(<TerminalView {...props} />, { wrapper: ({ children }) => <LanguageContext.Provider value={language}>{children}</LanguageContext.Provider> }) }
}
afterEach(() => { cleanup(); mocks.instances.length = 0; mocks.fits = 0; unsubscribe.mockClear() })
it('subscribes before attach, acknowledges after parsing, and cleans up; never fits hidden output', async () => {
  const { props, transport, view } = setup({ visible: false })
  await waitFor(() => expect(transport.attach).toHaveBeenCalled())
  expect(vi.mocked(transport.onOutput).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(transport.attach).mock.invocationCallOrder[0])
  listener({ id: 'one', sequence: 4, data: 'hello' })
  expect(transport.acknowledge).not.toHaveBeenCalled()
  mocks.instances[0].writes[0]()
  expect(transport.acknowledge).toHaveBeenCalledWith('one', 4)
  expect(mocks.fits).toBe(0)
  view.rerender(<TerminalView {...props} visible />)
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(mocks.instances[0].dispose).toHaveBeenCalledOnce()
})
it('always uses the native emulator without an independent editor or mode controls', async () => {
  const { props, transport, view } = setup()
  await waitFor(() => expect(transport.attach).toHaveBeenCalledOnce())
  const emulator = mocks.instances[0]
  expect(screen.queryByLabelText('Terminal command')).toBeNull()
  expect(document.querySelector('.terminal-view__shelf')).toBeNull()
  expect(screen.queryByText('Draft next command')).toBeNull()
  expect(emulator.options.disableStdin).toBe(false)
  expect(emulator.options.theme.cursor).not.toBe('transparent')
  emulator.data('echo native\r')
  await waitFor(() => expect(transport.write).toHaveBeenCalledWith('one', 'echo native\r'))
  view.rerender(<TerminalView {...props} info={{ ...props.info, state: 'running' }} />)
  emulator.data('\x03')
  await waitFor(() => expect(transport.write).toHaveBeenCalledWith('one', '\x03'))
  expect(emulator.options.disableStdin).toBe(false)
  view.rerender(<TerminalView {...props} />)
  expect(mocks.instances).toHaveLength(1)
})
it('shows live environments without remounting or interrupting native input', async () => {
  const { props, transport, view } = setup()
  await waitFor(() => expect(transport.attach).toHaveBeenCalledOnce())
  view.rerender(<TerminalView {...props} info={{ ...props.info, environment: { conda: '研究', venv: 'analysis env' } }} />)
  expect(screen.getByTitle('conda: 研究').textContent).toBe('conda: 研究')
  expect(screen.getByTitle('venv: analysis env').textContent).toBe('venv: analysis env')
  expect(screen.getByTitle('venv: analysis env').closest('footer')).toBeTruthy()
  view.rerender(<TerminalView {...props} info={{ ...props.info, environment: {} }} />)
  expect(screen.queryByTitle('conda: 研究')).toBeNull()
  expect(screen.queryByTitle('venv: analysis env')).toBeNull()
  expect(mocks.instances).toHaveLength(1)
  expect(transport.attach).toHaveBeenCalledOnce()
})
it('preserves ordered UTF-8 input across prompt/program transitions and chunk boundaries', async () => {
  const { props, transport, view } = setup()
  await waitFor(() => expect(transport.attach).toHaveBeenCalledOnce())
  let finish!: () => void
  vi.mocked(transport.write).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const text = 'a'.repeat(4095) + '😀尾' + 'b'.repeat(4096)
  mocks.instances[0].data(text)
  mocks.instances[0].data('\x03')
  expect(transport.write).toHaveBeenCalledTimes(1)
  view.rerender(<TerminalView {...props} info={{ ...props.info, state: 'running' }} />)
  await act(async () => { finish() })
  await waitFor(() => expect(transport.write).toHaveBeenCalledTimes(4))
  const chunks = vi.mocked(transport.write).mock.calls.map(([, data]) => data)
  expect(chunks.join('')).toBe(text + '\x03')
  expect(chunks.every(chunk => new TextDecoder().decode(new TextEncoder().encode(chunk)) === chunk)).toBe(true)
})
it('bounds queued input without silently truncating the next paste', async () => {
  const { transport } = setup()
  await waitFor(() => expect(transport.attach).toHaveBeenCalled())
  let finish!: () => void
  vi.mocked(transport.write).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  act(() => {
    mocks.instances[0].data('x'.repeat(65536))
    mocks.instances[0].data('overflow')
  })
  expect(screen.getByRole('alert').textContent).toContain('Terminal input buffer is full')
  await act(async () => { finish() })
  await waitFor(() => expect(transport.write).toHaveBeenCalledTimes(16))
  expect(vi.mocked(transport.write).mock.calls.map(([, data]) => data).join('')).toBe('x'.repeat(65536))
})
it('quotes only selected output without sending or changing the clipboard', async () => {
  const onQuote = vi.fn(), { transport } = setup({ onQuote })
  await waitFor(() => expect(transport.attach).toHaveBeenCalled())
  mocks.instances[0].getSelection.mockReturnValue('line one\nline two')
  fireEvent.contextMenu(screen.getByLabelText('Terminal output'))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Quote in conversation…' }))
  expect(onQuote).toHaveBeenCalledWith('line one\nline two')
  expect(transport.copyText).not.toHaveBeenCalled()
  expect(transport.write).not.toHaveBeenCalled()
})
it('offers copy, native bracketed paste and select-all actions', async () => {
  const { transport } = setup()
  await waitFor(() => expect(transport.attach).toHaveBeenCalled())
  const emulator = mocks.instances[0], output = screen.getByLabelText('Terminal output')
  emulator.getSelection.mockReturnValue('selected')
  fireEvent.contextMenu(output)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }))
  expect(transport.copyText).toHaveBeenCalledWith('selected')
  vi.mocked(transport.pasteText).mockResolvedValueOnce('echo pasted\n')
  fireEvent.contextMenu(output)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }))
  await waitFor(() => expect(emulator.paste).toHaveBeenCalledWith('echo pasted\n'))
  fireEvent.contextMenu(output)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Select all' }))
  expect(emulator.selectAll).toHaveBeenCalledOnce()
})
it('offers only font decrease/increase and forwards macOS zoom keys outside xterm', async () => {
  const { props, transport } = setup({ terminalFontSize: 18 })
  fireEvent.click(screen.getByLabelText('Increase terminal font size'))
  fireEvent.click(screen.getByLabelText('Decrease terminal font size'))
  expect(props.onFontSizeChange).toHaveBeenNthCalledWith(1, 19)
  expect(props.onFontSizeChange).toHaveBeenNthCalledWith(2, 17)
  expect(screen.getByRole('group', { name: 'Terminal font size' }).querySelectorAll('button')).toHaveLength(2)
  await waitFor(() => expect(transport.attach).toHaveBeenCalled())
  expect(mocks.instances[0].keyHandler({ metaKey: true, key: '+' })).toBe(false)
  expect(mocks.instances[0].keyHandler({ ctrlKey: true, key: 'c' })).toBe(true)
})
it('clears output without remounting, disables exited input and retains the final display', async () => {
  const { props, transport, view } = setup()
  await waitFor(() => expect(transport.attach).toHaveBeenCalledOnce())
  const emulator = mocks.instances[0]
  fireEvent.click(screen.getByLabelText('Clear terminal output'))
  expect(emulator.clear).toHaveBeenCalledOnce()
  view.rerender(<TerminalView {...props} info={{ ...props.info, state: 'exited' }} />)
  expect(mocks.instances).toHaveLength(1)
  expect(emulator.dispose).not.toHaveBeenCalled()
  expect(emulator.options.disableStdin).toBe(true)
  emulator.data('ignored')
  expect(transport.write).not.toHaveBeenCalled()
  fireEvent.contextMenu(screen.getByLabelText('Terminal output'))
  expect((screen.getByRole('menuitem', { name: 'Paste' }) as HTMLButtonElement).disabled).toBe(true)
})
it('explains oversized native pastes in Chinese without sending any input', async () => {
  const { transport } = setup({}, 'zh-CN')
  await waitFor(() => expect(transport.attach).toHaveBeenCalled())
  vi.mocked(transport.pasteText).mockResolvedValueOnce('界'.repeat(20481))
  fireEvent.contextMenu(screen.getByLabelText('终端输出'))
  fireEvent.click(screen.getByRole('menuitem', { name: '粘贴' }))
  expect((await screen.findByRole('alert')).textContent).toContain('粘贴内容超过 60 KiB，未向终端发送任何内容。')
  expect(transport.write).not.toHaveBeenCalled()
  expect(mocks.instances.at(-1).paste).not.toHaveBeenCalled()
})
