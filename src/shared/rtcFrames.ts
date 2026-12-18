import { parsePacket, type Body } from './pairing'

const MAX_MESSAGE = 64 * 1024 * 1024
const MAX_BUFFER = 128 * 1024
const HEADER = 5
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

// A reliable ordered channel needs just the type and length on the first
// chunk. Keep each following chunk binary, including split UTF-8 sequences.
export class Frames {
  private queue: { bytes: Uint8Array; binary: boolean; offset: number }[] = []
  private queued = 0
  private pace?: ReturnType<typeof setTimeout>
  private partial?: { bytes: Uint8Array; binary: boolean; offset: number }
  constructor(
    private channel: { readonly bufferedAmount: number; send(data: ArrayBuffer): void },
    private limit: number,
    private failed: () => void
  ) {
    if (!Number.isInteger(limit) || limit <= HEADER || limit > 16384) throw new Error('Invalid frame size')
  }
  write(body: Body) {
    const binary = body instanceof Uint8Array
    let bytes = binary ? body : encoder.encode(JSON.stringify(body))
    // Reject just this RPC when its result cannot fit in the outbound queue.
    if (!binary && body.t === 'result' && this.queued + bytes.length > MAX_MESSAGE) {
      bytes = encoder.encode(
        JSON.stringify({ t: 'result', id: body.id, ok: false, error: 'Response too large for the data channel' })
      )
    }
    if (
      !bytes.length ||
      bytes.length > MAX_MESSAGE ||
      this.queued + bytes.length > MAX_MESSAGE ||
      this.queue.length >= 4096
    ) {
      throw new Error('Data channel queue full')
    }
    this.queued += bytes.length
    this.queue.push({ bytes, binary, offset: 0 })
    this.flush()
  }
  close() {
    clearTimeout(this.pace)
    this.queue = []
    this.partial = undefined
  }
  flush() {
    if (this.pace) return
    // bufferedAmount can drain into SCTP faster than the UDP socket can send.
    // Yield between large bursts even on low-latency local connections.
    let budget = 64 * 1024
    while (this.queue.length && this.channel.bufferedAmount < MAX_BUFFER) {
      const current = this.queue[0]
      const { offset, bytes, binary } = current
      const header = offset === 0 ? HEADER : 0
      const end = Math.min(offset + this.limit - header, bytes.length)
      const part = new Uint8Array(header + end - offset)
      if (header) {
        part[0] = Number(binary)
        new DataView(part.buffer).setUint32(1, bytes.length)
      }
      part.set(bytes.subarray(offset, end), header)
      this.channel.send(part.buffer)
      this.queued -= end - offset
      current.offset = end
      if (end === bytes.length) this.queue.shift()
      budget -= part.length
      if (budget <= 0 && this.queue.length) {
        this.pace = setTimeout(() => {
          this.pace = undefined
          try {
            this.flush()
          } catch {
            this.failed()
          }
        }, 4)
        return
      }
    }
  }
  read(chunk: ArrayBuffer, authenticated: boolean): Body | undefined {
    if (!(chunk instanceof ArrayBuffer) || !chunk.byteLength || chunk.byteLength > 16384)
      throw new Error('Invalid chunk')
    let data = new Uint8Array(chunk)
    if (!this.partial) {
      const length = new DataView(chunk).getUint32(1)
      if (data.length <= HEADER || data[0] > 1 || !length || length > (authenticated ? MAX_MESSAGE : 2048)) {
        throw new Error('Invalid message')
      }
      this.partial = { bytes: new Uint8Array(length), binary: !!data[0], offset: 0 }
      data = data.subarray(HEADER)
    }
    const message = this.partial
    message.bytes.set(data, message.offset)
    message.offset += data.length
    if (message.offset < message.bytes.length) return
    this.partial = undefined
    if (message.binary) return message.bytes
    return parsePacket(JSON.parse(decoder.decode(message.bytes)))
  }
}
