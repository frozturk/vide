import { Pairing, type Body, type LinkState, type PairOptions } from './pairing'
import type { RtcEvent, RtcCommand } from './rtc'
import type { Signal } from './protocol'

interface Options extends Omit<PairOptions, 'fail' | 'send' | 'authenticated'> {
  signal(signal: Signal): void
  command(cmd: RtcCommand): void
}

// Pairing runs in Electron main (or the viewer itself). Only the ephemeral
// WebRTC connection and its framed bytes belong to the desktop preload.
export class Direct {
  private pairing?: Pairing
  private timer?: ReturnType<typeof setTimeout>
  private state: LinkState = { status: 'connecting' }
  private closed = false
  private blocked = false
  private offerer = false
  private retries = 0
  constructor(private options: Options) {}

  start(offerer: boolean, retry = false) {
    if (this.closed || this.blocked) return
    this.offerer = offerer
    this.options.command({ t: 'start', offerer, requestOffer: retry && !offerer })
  }
  signal(signal: Signal) {
    if (!this.closed && !this.blocked) this.options.command({ t: 'signal', signal })
  }
  write(body: Body) {
    this.pairing?.send(body)
  }
  confirm(code: string) {
    this.pairing?.confirm(code)
  }
  retry() {
    if (this.closed || this.blocked) return
    this.retries = 0
    this.restart()
  }
  private restart() {
    this.reset({ status: 'connecting' })
    this.options.command({ t: 'retry' })
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.pairing?.close()
    this.pairing = undefined
    this.options.command({ t: 'close' })
  }
  private reset(state: LinkState) {
    clearTimeout(this.timer)
    this.pairing?.close()
    this.pairing = undefined
    this.state = state
    this.options.state(state)
  }
  reject(reason: 'changed' | 'rejected' = 'rejected') {
    if (this.closed || this.blocked) return
    this.blocked = true
    this.options.command({ t: 'close' })
    this.reset({ status: reason })
  }

  event(event: RtcEvent) {
    if (this.closed || this.blocked) return
    const { command, signal, state } = this.options
    switch (event.t) {
      case 'signal':
        return signal(event.signal)
      case 'data':
        return this.pairing?.receive(event.body)
      case 'failed':
        this.reset({ status: 'failed' })
        // Only the offerer schedules retries. Leave restrictive networks at
        // a stable error after two attempts until the user chooses Retry.
        if (this.offerer && this.retries < 2 && !this.closed && !this.blocked) {
          this.timer = setTimeout(() => this.restart(), 2000 * 2 ** this.retries++)
        }
        return
      case 'reset':
        return this.reset({ status: 'connecting' })
      case 'recovering':
        return state({ status: 'reconnecting' })
      case 'recovered':
        return state(this.state)
      case 'open':
        if (this.pairing) return this.reject()
        this.timer = setTimeout(() => this.reject(), 15000)
        this.pairing = new Pairing({
          ...this.options,
          authenticated: () => command({ t: 'authenticated', token: event.token }),
          send: (body) => command({ t: 'send', token: event.token, body }),
          fail: (reason) => this.reject(reason),
          state: (next) => {
            this.state = next
            clearTimeout(this.timer)
            if (next.status === 'direct') this.retries = 0
            else this.timer = setTimeout(() => this.reject(), 300000)
            state(next)
          }
        })
        this.pairing.open(event.local, event.remote)
    }
  }
}
