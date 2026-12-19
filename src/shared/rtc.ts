import { Frames } from './rtcFrames'
import type { Body } from './pairing'
import type { Signal } from './protocol'

export type RtcCommand =
  | { t: 'start'; offerer: boolean; requestOffer: boolean }
  | { t: 'signal'; signal: Signal }
  | { t: 'send'; body: Body; token: string }
  | { t: 'authenticated'; token: string }
  | { t: 'close' | 'retry' }
export type RtcEvent =
  | { t: 'signal'; signal: Signal }
  | { t: 'data'; body: Body }
  | { t: 'open'; token: string; local: string; remote: string }
  | { t: 'reset' | 'failed' | 'unanswered' | 'recovering' | 'recovered' }

function fingerprint(description: RTCSessionDescription | null): string {
  const values = description?.sdp.match(/^a=fingerprint:.*$/gm)
  if (values?.length !== 1 || !/^a=fingerprint:sha-256 ([\da-f]{2}:){31}[\da-f]{2}$/i.test(values[0])) {
    throw new Error('Expected one SHA-256 DTLS fingerprint')
  }
  return values[0].toLowerCase()
}

// Only one side creates offers, including ICE restarts. Serialize SDP and
// trickled candidates, and discard late callbacks from replaced attempts.
export class RtcLink {
  private pc?: RTCPeerConnection
  private frames?: Frames
  private authenticated = false
  private token?: string
  private attempt = ''
  private closed = false
  private restarting = false
  private timer?: ReturnType<typeof setTimeout>
  private work = Promise.resolve()
  private pending: Signal[] = []
  private described = false

  constructor(
    private offerer: boolean,
    private emit: (event: RtcEvent) => void
  ) {}

  run(cmd: RtcCommand) {
    if (this.closed) return
    if (cmd.t === 'close') {
      this.closed = true
      this.clear()
      return
    }
    // Never carry delayed main-process writes into a replacement channel.
    if ('token' in cmd && cmd.token !== this.token) return
    if (cmd.t === 'send') {
      try {
        this.frames?.write(cmd.body)
      } catch {
        this.failed()
      }
      return
    }
    if (cmd.t === 'authenticated') {
      this.authenticated = true
      return
    }
    this.work = this.work
      .then(async () => {
        if (this.closed) return
        if (cmd.t === 'signal') return this.signal(cmd.signal)
        if (cmd.t === 'start') await this.start(cmd.requestOffer)
        else if (cmd.t === 'retry') await this.start(true)
      })
      .catch(() => this.failed())
  }

  private clear() {
    clearTimeout(this.timer)
    const pc = this.pc
    this.pc = undefined
    this.authenticated = false
    this.token = undefined
    this.frames?.close()
    this.frames = undefined
    this.restarting = false
    this.described = false
    this.pending = []
    pc?.close()
  }
  private failed(reason: 'failed' | 'unanswered' = 'failed') {
    if (this.closed) return
    const notify = !this.offerer && this.authenticated
    this.clear()
    this.emit({ t: reason })
    if (notify) this.emit({ t: 'signal', signal: { kind: 'retry', attempt: this.attempt } })
  }
  private async start(requestOffer: boolean) {
    this.clear()
    this.emit({ t: 'reset' })
    this.timer = setTimeout(() => {
      // Only a published offer that timed out before an answer indicates
      // missing signaling. ICE can fail even after both descriptions arrive.
      const unanswered = this.offerer && this.described && !this.pc?.remoteDescription
      this.failed(unanswered ? 'unanswered' : 'failed')
    }, 15000)
    if (this.offerer) {
      this.attempt = crypto.randomUUID()
      const pc = this.create()
      this.bind(pc, pc.createDataChannel('vide', { ordered: true }))
      await this.describe(pc, await pc.createOffer())
    } else if (requestOffer) {
      // Manual retries can follow cancellation or a lost first offer. There
      // may be no attempt ID yet. Automatic recovery stays attempt-scoped.
      this.emit({ t: 'signal', signal: { kind: 'request-offer' } })
    }
  }

  private async signal(signal: Signal) {
    if (signal.kind === 'request-offer') {
      if (this.offerer) await this.start(false)
      return
    }
    if (signal.kind === 'offer' && !this.offerer && this.attempt !== signal.attempt) {
      this.clear()
      this.emit({ t: 'reset' })
      this.attempt = signal.attempt
      this.timer = setTimeout(() => this.failed(), 15000)
      this.create()
    }
    if (signal.attempt !== this.attempt) return
    if (signal.kind === 'retry' && this.offerer) {
      await this.start(true)
      return
    }
    const pc = this.pc
    if (!pc) return
    if (signal.kind === 'ice') {
      if (!pc.remoteDescription) throw new Error('Missing description')
      await pc.addIceCandidate({ candidate: signal.candidate, sdpMid: signal.mid, sdpMLineIndex: 0 })
    } else if (signal.kind === 'offer' && !this.offerer) {
      const previous = pc.remoteDescription && fingerprint(pc.remoteDescription)
      await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp })
      if (previous && previous !== fingerprint(pc.remoteDescription)) throw new Error('DTLS identity changed')
      await this.describe(pc, await pc.createAnswer())
    } else if (signal.kind === 'answer' && this.offerer) {
      const previous = pc.remoteDescription && fingerprint(pc.remoteDescription)
      await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp })
      if (previous && previous !== fingerprint(pc.remoteDescription)) throw new Error('DTLS identity changed')
    }
  }
  private async describe(pc: RTCPeerConnection, description: RTCSessionDescriptionInit) {
    if (pc !== this.pc) return
    this.described = false
    await pc.setLocalDescription(description)
    if (pc !== this.pc) return
    const { type, sdp } = pc.localDescription!
    if (type !== 'offer' && type !== 'answer') throw new Error('Invalid description')
    this.emit({ t: 'signal', signal: { kind: type, attempt: this.attempt, sdp } })
    this.described = true
    for (const signal of this.pending.splice(0)) this.emit({ t: 'signal', signal })
  }
  private create() {
    const pc = (this.pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] }))
    pc.onicecandidate = ({ candidate }) => {
      if (pc !== this.pc || !candidate?.candidate || candidate.sdpMid === null) return
      const signal: Signal = {
        kind: 'ice',
        attempt: this.attempt,
        candidate: candidate.candidate,
        mid: candidate.sdpMid
      }
      if (!this.described) this.pending.push(signal)
      else this.emit({ t: 'signal', signal })
    }
    pc.ondatachannel = ({ channel }) => {
      if (pc !== this.pc || this.offerer || this.frames || channel.label !== 'vide') return channel.close()
      this.bind(pc, channel)
    }
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc || !this.frames) return
      if (pc.connectionState === 'connected' && this.restarting) {
        clearTimeout(this.timer)
        this.restarting = false
        this.emit({ t: 'recovered' })
      } else if (['disconnected', 'failed'].includes(pc.connectionState) && !this.restarting) {
        this.restarting = true
        this.emit({ t: 'recovering' })
        this.timer = setTimeout(() => this.failed(), 15000)
        if (this.offerer) {
          this.work = this.work
            .then(async () => {
              if (pc === this.pc) await this.describe(pc, await pc.createOffer({ iceRestart: true }))
            })
            .catch(() => this.failed())
        }
      }
    }
    return pc
  }
  private bind(pc: RTCPeerConnection, dc: RTCDataChannel) {
    dc.binaryType = 'arraybuffer'
    dc.bufferedAmountLowThreshold = 32 * 1024
    const guard = (fn: () => void) => {
      if (pc !== this.pc) return
      try {
        fn()
      } catch {
        this.failed()
      }
    }
    const open = () =>
      guard(() => {
        if (this.frames || !dc.ordered || dc.maxRetransmits != null || dc.maxPacketLifeTime != null)
          throw new Error('Invalid channel')
        clearTimeout(this.timer)
        this.frames = new Frames(dc, Math.min(16384, pc.sctp?.maxMessageSize || 16384), () =>
          guard(() => this.failed())
        )
        this.token = crypto.randomUUID()
        this.emit({
          t: 'open',
          token: this.token,
          local: fingerprint(pc.localDescription),
          remote: fingerprint(pc.remoteDescription)
        })
      })
    if (dc.readyState === 'open') open()
    else dc.onopen = open
    dc.onbufferedamountlow = () => guard(() => this.frames?.flush())
    dc.onmessage = (event) =>
      guard(() => {
        const body = this.frames!.read(event.data, this.authenticated)
        if (body) this.emit({ t: 'data', body })
      })
    dc.onclose = dc.onerror = () => guard(() => this.failed())
  }
}
