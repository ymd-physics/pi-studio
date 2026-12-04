export interface TerminalInfo {
  id: string
  name: string
  workspace: string
  cwd: string
  shell: string
  state: 'starting' | 'ready' | 'running' | 'exited'
  promptContext?: string
  /** Last prompt's environment, reported by the integrated shell (not the app process). */
  environment?: { conda?: string; venv?: string }
  reason?: string
  exitCode?: number
}

export interface TerminalOutputPacket { id: string; sequence: number; data: string }

export interface TerminalTransport {
  attach(id: string): Promise<void>
  acknowledge(id: string, sequence: number): Promise<void>
  resize(id: string, cols: number, rows: number): Promise<void>
  write(id: string, data: string): Promise<void>
  onOutput(listener: (packet: TerminalOutputPacket) => void): () => void
  copyText(text: string): Promise<void>
  pasteText(): Promise<string>
}
