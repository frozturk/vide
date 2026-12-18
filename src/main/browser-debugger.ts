import type { Cdp, CdpListener, CdpSend, Frames } from './browser-agent'
import { deadline } from './browser-policy'

// One owned attachment per native page. Keep iframe discovery alive between
// commands, but yield immediately to DevTools or Playwright when idle.
export class BrowserDebugger implements Cdp {
  private children: Frames = new Map()
  private listeners = new Set<CdpListener>()
  private timer?: ReturnType<typeof setTimeout>
  private attached = false
  private tracking = false

  constructor(private wc: Electron.WebContents) {}

  private message = (_event: unknown, method: string, params: any, session?: string): void => {
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
      this.children.set(params.targetInfo.targetId, { session: params.sessionId, url: params.targetInfo.url })
    }
    if (method === 'Target.detachedFromTarget') {
      for (const [id, frame] of this.children) if (frame.session === params.sessionId) this.children.delete(id)
    }
    for (const listener of this.listeners) listener(method, params, session)
  }

  private detached = (): void => {
    clearTimeout(this.timer)
    this.attached = this.tracking = false
    this.children.clear()
    this.listeners.clear()
    if (!this.wc.isDestroyed()) {
      this.wc.debugger.off('message', this.message)
      this.wc.debugger.off('detach', this.detached)
    }
  }

  async connect(): Promise<void> {
    clearTimeout(this.timer)
    if (this.attached) return
    const client = this.wc.debugger
    if (client.isAttached())
      throw new Error('Tab already has a debugger attached; close DevTools or disconnect the other client')
    client.attach('1.3')
    this.attached = true
    client.on('message', this.message)
    client.on('detach', this.detached)
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  }

  idle(): void {
    if (this.attached) this.timer = setTimeout(() => this.close(), 30_000)
  }

  close(): void {
    if (!this.attached) return
    this.detached()
    if (!this.wc.isDestroyed() && this.wc.debugger.isAttached()) this.wc.debugger.detach()
  }

  send: CdpSend = async (method, params, session) => {
    if (!this.attached || this.wc.isDestroyed()) throw new Error('Browser debugger disconnected')
    return deadline(this.wc.debugger.sendCommand(method, params, session))
  }

  on(listener: CdpListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async frames(): Promise<Frames> {
    if (!this.tracking) {
      await this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
      this.tracking = true
    }
    return this.children
  }
}
