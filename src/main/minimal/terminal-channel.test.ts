import { connect, type Socket } from 'node:net'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { TerminalChannel } from './terminal-channel'

async function peer(channel: TerminalChannel): Promise<Socket> {
  const socket = connect(channel.path)
  await once(socket, 'connect')
  socket.write(`0;hello;1;${channel.token};123\n`)
  await vi.waitFor(() => expect(channel.connected).toBe(true))
  return socket
}
const hex = (text: string) => Buffer.from(text).toString('hex')
it('authenticates read-only prompt and program events without sending shell input', async () => {
  const events: any[] = [], failed = vi.fn()
  const channel = await TerminalChannel.create(e => events.push(e), failed)
  channel.expectPid(123)
  const socket = await peer(channel), received = vi.fn()
  socket.on('data', received)
  try {
    socket.write(`0;init;sta`)
    socket.write(`rt;1;${hex('/tmp/研究')};;\n0;finish;start;1\n0;running;1\n`)
    await vi.waitFor(() => expect(events).toHaveLength(3))
    expect(events).toEqual([
      { type: 'init', context: 'start', generation: 1, cwd: '/tmp/研究', environment: {} },
      { type: 'finish', context: 'start', generation: 1 }, { type: 'running', generation: 1 },
    ])
    expect(received).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    expect(channel).not.toHaveProperty('request')
    expect(channel).not.toHaveProperty('dispatch')
  } finally { socket.destroy(); await channel.close() }
})
it('decodes bounded environment labels, strips controls, and clears deactivated names', async () => {
  const events: any[] = [], failed = vi.fn()
  const channel = await TerminalChannel.create(e => events.push(e), failed)
  channel.expectPid(123)
  const socket = await peer(channel)
  try {
    socket.write(`0;init;start;1;${hex('/tmp')};${hex('\x1b[31m研究\x1b[0m\n')};${hex('(analysis env) ')}\n`)
    await vi.waitFor(() => expect(events).toHaveLength(1))
    expect(events[0].environment).toEqual({ conda: '研究', venv: 'analysis env' })
    socket.write(`0;init;start;2;${hex('/tmp')};;\n`)
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events[1].environment).toEqual({})
    socket.write(`0;init;start;3;${hex('/tmp')};${hex('x'.repeat(200))};\n`)
    await vi.waitFor(() => expect(events).toHaveLength(3))
    expect(events[2].environment.conda).toHaveLength(128)
    expect(failed).not.toHaveBeenCalled()
  } finally { socket.destroy(); await channel.close() }
})
it.each(['wrong-token', 'wrong-pid'])('rejects %s without disabling the legitimate peer', async problem => {
  const failed = vi.fn()
  const channel = await TerminalChannel.create(() => {}, failed); channel.expectPid(123)
  const bad = connect(channel.path); await once(bad, 'connect')
  bad.write(`0;hello;1;${problem === 'wrong-token' ? 'wrong' : channel.token};${problem === 'wrong-pid' ? 456 : 123}\n`)
  await once(bad, 'close')
  expect(failed).not.toHaveBeenCalled()
  const socket = await peer(channel)
  socket.destroy(); await channel.close()
})
it.each([
  '0;init;start;1;ff;;\n', '0;init;start;1;00;;\n', '0;init;start;0;2f;;\n',
  '0;init;start;1000000001;2f;;\n', '0;init;start;1;2f;ff;\n',
  '0;running;1;unexpected\n', '1;loaded;1\n', '0;init;start;fixed;1;2f;;\n',
  'x'.repeat(16385), '\x00\n',
])('fails closed on a malformed authenticated metadata frame (%#)', async frame => {
  const failed = vi.fn(), events: any[] = []
  const channel = await TerminalChannel.create(e => events.push(e), failed); channel.expectPid(123)
  const socket = await peer(channel)
  try {
    socket.write(frame)
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce())
    expect(events).toEqual([])
    expect(channel.connected).toBe(false)
  } finally { socket.destroy(); await channel.close() }
})
it('rejects a second peer and closes idempotently without reporting deliberate shutdown as failure', async () => {
  const failed = vi.fn()
  const channel = await TerminalChannel.create(() => {}, failed); channel.expectPid(123)
  const socket = await peer(channel), other = connect(channel.path)
  await once(other, 'close')
  expect(channel.connected).toBe(true)
  await channel.close(); await channel.close()
  socket.destroy()
  expect(channel.connected).toBe(false)
  expect(failed).not.toHaveBeenCalled()
})
