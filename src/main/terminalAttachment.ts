import { attach, listSessions, type Attached } from './litemux'

// A lost socket only ends this subscription. Only an X frame or a
// successful inventory read showing the process is gone ends the session.
export class TerminalAttachment {
  private socket?: Attached
  private timer?: ReturnType<typeof setTimeout>
  private delay = 100
  private closed = false

  constructor(
    private info: string,
    private name: string,
    private events: {
      data(text: string): void
      exit(code: number): void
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
      if (!sessions.some((s) => s.name === this.name)) return this.events.exit(-1)
      await this.connect()
      if (!this.closed) this.events.connected(true)
    } catch {
      this.retry()
    }
  }

  detach() {
    this.closed = true
    clearTimeout(this.timer)
    this.socket?.detach()
    this.socket = undefined
  }
  write(data: string) {
    this.socket?.write(data)
  }
  resize(cols: number, rows: number) {
    this.socket?.resize(cols, rows)
  }
}
