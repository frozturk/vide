import { parseResult, remoteEvents, type Invoke, type Subscribe } from '../../shared/channels'
import { viewerOverlay } from './components/ViewerOverlay'
import { RemoteRequests } from '../../shared/remoteRequests'
import { viewerConnection } from './viewerConnection'
import { createApi } from '../../shared/api'
import { decodePtyFrame } from '../../shared/ptyFrame'
import type { VideApi } from '../../shared/types'

export function createWebApi(onOpen: () => void, onClose: () => void): VideApi {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const requests = new RemoteRequests()
  const write = viewerConnection(
    viewerOverlay(),
    onOpen,
    () => {
      requests.cancel('Connection lost')
      onClose()
    },
    (msg) => {
      if (msg instanceof Uint8Array) {
        const frame = decodePtyFrame(msg)
        if (!frame) return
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

  return {
    ...createApi(invoke, send, on),
    openExternal: async (target) => {
      window.open(target, '_blank', 'noopener,noreferrer')
    },
    clipboardReadText: async () => navigator.clipboard?.readText?.().catch(() => '') ?? ''
  }
}
