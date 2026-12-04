import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import type { TerminalInfo } from '../../../packages/shared/terminal'

export type TerminalChannelEvent =
  | { type: 'init'; context: string; generation: number; cwd: string; environment: TerminalInfo['environment'] }
  | { type: 'finish'; context: string; generation: number }
  | { type: 'running'; generation: number }
const FRAME_LIMIT = 16 * 1024
const generationNumber = (s: string) => /^[1-9][0-9]{0,9}$/.test(s) && Number(s) <= 1_000_000_000
function decode(hex: string): string {
  if (hex.length > 8192 || !/^(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new Error('Invalid terminal frame')
  const bytes = Buffer.from(hex, 'hex')
  const text = bytes.toString('utf8')
  if (text.includes('\0') || !Buffer.from(text).equals(bytes)) throw new Error('Invalid terminal frame')
  return text
}

/** Authenticated, read-only shell metadata. User input goes exclusively through the PTY. */
export class TerminalChannel {
  readonly token = randomBytes(24).toString('hex')
  private server!: Server
  private socket?: Socket
  private sockets = new Set<Socket>()
  private expectedPid?: number
  private closed = false
  private directoryCleanup?: Promise<void>
  private constructor(readonly directory: string, readonly path: string, private event: (event: TerminalChannelEvent) => void, private failed: () => void) {}

  static async create(event: (event: TerminalChannelEvent) => void, failed: () => void): Promise<TerminalChannel> {
    // Keep under Darwin's short sockaddr_un limit even when TMPDIR is long.
    const directory = await mkdtemp(join(tmpdir().length < 50 ? tmpdir() : '/tmp', 'pt-'))
    await chmod(directory, 0o700)
    const channel = new TerminalChannel(directory, join(directory, 's'), event, failed)
    channel.server = createServer(socket => channel.accept(socket))
    channel.server.maxConnections = 16
    try {
      await new Promise<void>((resolve, reject) => {
        channel.server.once('error', reject)
        channel.server.listen(channel.path, () => { channel.server.off('error', reject); resolve() })
      })
      channel.server.on('error', () => channel.fail())
      return channel
    } catch (error) { await rm(directory, { recursive: true, force: true }); throw error }
  }

  expectPid(pid: number) { this.expectedPid = pid }
  get connected() { return !!this.socket && !this.closed }

  private accept(socket: Socket) {
    if (this.closed || this.socket) { socket.destroy(); return }
    this.sockets.add(socket)
    let buffer = Buffer.alloc(0)
    let authenticated = false
    const timer = setTimeout(() => socket.destroy(), 2000)
    socket.on('error', () => { if (authenticated) this.fail() })
    socket.on('close', () => { this.sockets.delete(socket); clearTimeout(timer); if (authenticated && !this.closed) this.fail() })
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      while (true) {
        const end = buffer.indexOf(10)
        if (end < 0) { if (buffer.length > FRAME_LIMIT) { if (authenticated) this.fail(); else socket.destroy() }; return }
        if (end > FRAME_LIMIT) { if (authenticated) this.fail(); else socket.destroy(); return }
        const frame = buffer.subarray(0, end)
        if (frame.some(byte => byte < 0x20 || byte > 0x7e)) { if (authenticated) this.fail(); else socket.destroy(); return }
        const line = frame.toString('ascii')
        buffer = buffer.subarray(end + 1)
        if (!authenticated) {
          if (line !== `0;hello;1;${this.token};${this.expectedPid}` || !this.expectedPid || this.socket) { socket.destroy(); return }
          authenticated = true; this.socket = socket; clearTimeout(timer)
        } else {
          try { this.receive(line) } catch { this.fail(); return }
        }
      }
    })
  }

  private receive(line: string) {
    const [id, kind, ...rest] = line.split(';')
    if (id !== '0') throw new Error('Invalid terminal frame')
    if (kind === 'init' && rest.length === 5 && /^[a-z-]{1,32}$/.test(rest[0]) && generationNumber(rest[1])) {
      const label = (hex: string) => stripVTControlCharacters(decode(hex)).replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 128)
      const environment: TerminalInfo['environment'] = {}
      const conda = label(rest[3]), venv = label(rest[4]).replace(/^\((.*)\)$/, '$1').trim()
      if (conda) environment.conda = conda
      if (venv) environment.venv = venv
      this.event({ type: 'init', context: rest[0], generation: Number(rest[1]), cwd: decode(rest[2]), environment }); return
    }
    if (kind === 'finish' && rest.length === 2 && /^[a-z-]{1,32}$/.test(rest[0]) && generationNumber(rest[1])) { this.event({ type: 'finish', context: rest[0], generation: Number(rest[1]) }); return }
    if (kind === 'running' && rest.length === 1 && generationNumber(rest[0])) { this.event({ type: 'running', generation: Number(rest[0]) }); return }
    throw new Error('Invalid terminal event')
  }

  private fail() { if (!this.closed) { void this.close().catch(() => {}); this.failed() } }
  async close() {
    if (!this.closed) {
      this.closed = true
      for (const socket of this.sockets) socket.destroy()
      this.server.close()
    }
    if (!this.directoryCleanup) this.directoryCleanup = rm(this.directory, { recursive: true, force: true }).catch(error => {
      this.directoryCleanup = undefined
      throw error
    })
    await this.directoryCleanup
  }
}
