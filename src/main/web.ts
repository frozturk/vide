import { parseInput, remoteEvents } from '../shared/channels'
import { app } from 'electron'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { encodePtyFrame } from '../shared/ptyFrame'
import { registerClient, unregisterClient } from './clients'
import { cancelScripts } from './lifecycle'
import { detachClient } from './pty'
import { runtimeStateFile } from './runtime'
import { ChatPush, PushDevices } from './chatPush'
import type { ChatUpdate } from '../shared/chat'
import type { Packet, PeerWrite } from './relay'

interface Dispatch {
  invoke(channel: string, arg: unknown, clientId: string): Promise<unknown>
  send(channel: string, arg: unknown, clientId: string): void
  blocked: Set<string>
}

const FLUSH_MS = 100
const FRAME_BYTES = 256 * 1024
let dispatch: Dispatch
let alerts: ChatPush | undefined
let devices: PushDevices | undefined

export function configureRemote(d: Dispatch) {
  dispatch = d
}

export function allowPush(ids: string[]) {
  devices ??= new PushDevices(join(app.getPath('userData'), runtimeStateFile('subscriptions')))
  devices.allowed = new Set(ids)
  alerts ??= new ChatPush(join(app.getPath('userData'), runtimeStateFile('push')), devices)
}

export function notifyChat({ scope, alert }: ChatUpdate): void {
  if (alert) void alerts?.send(scope, alert).catch(() => console.warn('[vide/push] Alerts unavailable'))
}

// Enrolled desktops and browsers share dispatch and PTY lifecycle.
// Only browser viewers can register a push subscription.
export function openRemoteClient(write: PeerWrite, deviceId?: string) {
  const clientId = (deviceId ? 'web-' : 'peer-') + randomUUID()
  let closed = false
  const reply: PeerWrite = (body) => {
    if (!closed) write(body)
  }
  const output = new Map<string, Buffer[]>()
  let flushTimer: NodeJS.Timeout | null = null
  const flush = (): void => {
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = null
    for (const [agentId, parts] of output) {
      const data = Buffer.concat(parts)
      for (let i = 0; i < data.length; i += FRAME_BYTES)
        reply(encodePtyFrame(agentId, data.subarray(i, i + FRAME_BYTES)))
    }
    output.clear()
  }
  registerClient(clientId, (ch, payload) => {
    if (closed) return
    if (ch !== 'pty:data') {
      flush()
      return reply({ t: 'event', ch, payload })
    }
    const { agentId, data } = remoteEvents['pty:data'].parse(payload)
    // litemux starts each attachment with a complete screen reset and
    // snapshot. Keep that write intact so xterm can restore the viewport.
    if (typeof data === 'string' && data.startsWith('\x1bc')) {
      flush()
      return reply(encodePtyFrame(agentId, Buffer.from(data)))
    }
    const parts = output.get(agentId)
    if (parts) parts.push(Buffer.from(data))
    else output.set(agentId, [Buffer.from(data)])
    flushTimer ??= setTimeout(flush, FLUSH_MS)
  })
  const receive = async (msg: Packet): Promise<void> => {
    if (closed || !dispatch || typeof msg.ch !== 'string') return
    if (msg.t === 'send') return dispatch.send(msg.ch, msg.arg, clientId)
    if (msg.t !== 'invoke' || typeof msg.id !== 'number' || !Number.isSafeInteger(msg.id)) return
    if (dispatch.blocked.has(msg.ch))
      return reply({ t: 'result', id: msg.id, ok: false, error: `${msg.ch} is only available in the desktop app` })
    try {
      // Only an enrolled viewer may manage its own subscription.
      let value: unknown
      if (msg.ch === 'chat:pushInfo' || msg.ch === 'chat:pushSet') {
        if (!deviceId || !alerts) throw new Error('Push alerts unavailable')
        if (msg.ch === 'chat:pushInfo') {
          parseInput(msg.ch, msg.arg)
          value = alerts.info(deviceId)
        } else alerts.set(deviceId, parseInput(msg.ch, msg.arg))
      } else value = await dispatch.invoke(msg.ch, msg.arg, clientId)
      reply({ t: 'result', id: msg.id, ok: true, value })
    } catch (err) {
      reply({ t: 'result', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) })
    } finally {
      // An attach may have completed after revocation removed this client.
      if (closed) detachClient(clientId)
    }
  }
  return {
    receive,
    close() {
      closed = true
      if (flushTimer) clearTimeout(flushTimer)
      cancelScripts(clientId)
      unregisterClient(clientId)
      detachClient(clientId)
    }
  }
}
