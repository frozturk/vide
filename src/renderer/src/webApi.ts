import { parseResult, remoteEvents, type Invoke, type Subscribe } from '../../shared/channels'
import { viewerOverlay } from './components/ViewerOverlay'
import { RemoteRequests } from '../../shared/remoteRequests'
import { viewerConnection } from './viewerConnection'
import { createApi } from '../../shared/api'
import { decodePtyFrame } from '../../shared/ptyFrame'
import type { VideApi } from '../../shared/types'

export interface WebConnection {
  onOpen(cb: (reconnected: boolean) => void): void
  onClose(cb: () => void): void
}

export function createWebApi(): { api: VideApi; connection: WebConnection; ready: Promise<void> } {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const requests = new RemoteRequests()
  const openCbs: ((reconnected: boolean) => void)[] = []
  const closeCbs: (() => void)[] = []
  let opened = false
  let markReady: () => void = () => {}
  const ready = new Promise<void>((r) => (markReady = r))

  const write = viewerConnection(
    viewerOverlay(),
    () => {
      const reconnected = opened
      opened = true
      markReady()
      for (const cb of openCbs) cb(reconnected)
    },
    () => {
      requests.cancel('Connection lost')
      if (opened) for (const cb of closeCbs) cb()
    },
    (msg) => {
      if (msg instanceof Uint8Array) {
        const frame = decodePtyFrame(msg)
        for (const cb of listeners.get('pty:data') ?? []) cb(frame)
        return
      }
      if (msg.t === 'event' && typeof msg.ch === 'string' && msg.ch !== 'pty:data') {
        for (const cb of listeners.get(msg.ch) ?? []) cb(msg.payload)
        return
      }
      requests.receive(msg)
    }
  )

  const invoke: Invoke = async (ch, ...[arg]) => {
    const result = await requests.invoke(ch, arg, (packet) => {
      if (!write(packet)) throw new Error('Connection lost')
    })
    return parseResult(ch, result)
  }

  const send = (ch: string, arg: unknown): void => {
    write({ t: 'send', ch, arg })
  }

  const on: Subscribe = (ch, callback) => {
    const cb = (payload: unknown) => {
      const result = remoteEvents[ch].safeParse(payload)
      if (result.success) callback(result.data)
    }
    const set = listeners.get(ch) ?? new Set()
    set.add(cb)
    listeners.set(ch, set)
    return () => set.delete(cb)
  }

  const api: VideApi = {
    ...createApi(invoke, send, on),
    openExternal: async (target) => {
      window.open(target, '_blank', 'noopener,noreferrer')
    },
    clipboardReadText: async () => navigator.clipboard?.readText?.().catch(() => '') ?? ''
  }

  return {
    api,
    connection: {
      onOpen: (cb) => openCbs.push(cb),
      onClose: (cb) => closeCbs.push(cb)
    },
    ready
  }
}
