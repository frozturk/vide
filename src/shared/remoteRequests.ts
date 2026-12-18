import type { Packet } from './pairing'

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

// IDs never repeat across reconnects. A late reply cannot settle a new call.
export class RemoteRequests {
  private sequence = 0
  private pending = new Map<number, Pending>()

  invoke(ch: string, arg: unknown, write: (packet: Packet) => void): Promise<unknown> {
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        write({ t: 'invoke', id, ch, arg })
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  receive(msg: Packet): void {
    if (msg.t !== 'result' || typeof msg.id !== 'number') return
    const request = this.pending.get(msg.id)
    if (!request) return
    this.pending.delete(msg.id)
    if (msg.ok === true) request.resolve(msg.value)
    else request.reject(new Error(typeof msg.error === 'string' && msg.error ? msg.error : 'Remote request failed'))
  }

  cancel(reason: string): void {
    for (const request of this.pending.values()) request.reject(new Error(reason))
    this.pending.clear()
  }
}
