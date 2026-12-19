import { serverAbsent } from './terminalSessions'
import { attach, listSessions, type Attached } from './litemux'

// A lost socket ends only this subscription. Confirm process or server
// exit before telling clients that the session ended.
export class TerminalAttachment {
  private socket?: Attached
  private timer?: ReturnType<typeof setTimeout>
  private delay = 100
  private absent = false
  private closed = false

  constructor(
    private info: string,
    private name: string,
    private events: {
      data(text: string): void
      exit(code?: number): void
      connected(value: boolean): void
    }
  ) {}

  get connected() {
    return !!this.socket
  }

  async connect() {
    const socket = await attach(this.info, this.name)
    if (this.closed) return socket.detach()
    this.socket = socket
    this.delay = 100
    socket.onData(this.events.data)
    socket.onExit(({ exitCode }) => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.events.exit(exitCode)
    })
    socket.onDisconnect(() => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.retry()
    })
  }

  retry() {
    if (this.closed || this.timer) return
    this.events.connected(false)
    this.timer = setTimeout(() => void this.reconcile(), this.delay)
    this.delay = Math.min(this.delay * 2, 5000)
  }

  private async reconcile() {
    this.timer = undefined
    try {
      const sessions = await listSessions(this.info)
      if (this.closed) return
      this.absent = false
      if (!sessions.some((s) => s.name === this.name)) return this.events.exit()
      await this.connect()
      if (!this.closed) this.events.connected(true)
    } catch (error) {
      if (this.closed) return
      // The server removes its connection file when the last shell exits.
      // Verify absence twice, keeping timeouts and other errors retryable.
      const absent = serverAbsent(error as NodeJS.ErrnoException)
      if (absent && this.absent) return this.events.exit()
      this.absent = absent
      this.retry()
    }
  }

  stopRecovery() {
    this.closed = true
    clearTimeout(this.timer)
  }

  detach() {
    this.stopRecovery()
    this.socket?.detach()
    this.socket = undefined
  }
  // Multi-step submissions must never continue on a replacement socket.
  writer() {
    const socket = this.socket
    return (data: string) => {
      if (!socket || socket !== this.socket) throw new Error('Terminal disconnected before submission')
      socket.write(data)
    }
  }

  write(data: string) {
    this.socket?.write(data)
  }
  resize(cols: number, rows: number) {
    this.socket?.resize(cols, rows)
  }
}
