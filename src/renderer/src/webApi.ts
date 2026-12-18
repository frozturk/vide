import { viewerConnection } from './viewerConnection'
import { createApi } from '../../shared/api'
import { decodePtyFrame } from '../../shared/ptyFrame'
import type { VideApi } from '../../shared/types'

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

export interface WebConnection {
  onOpen(cb: (reconnected: boolean) => void): void
  onClose(cb: () => void): void
}

export function createWebApi(): { api: VideApi; connection: WebConnection; ready: Promise<void> } {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const pending = new Map<number, Pending>()
  const openCbs: ((reconnected: boolean) => void)[] = []
  const closeCbs: (() => void)[] = []
  let seq = 0
  let opened = false
  let markReady: () => void = () => {}
  const ready = new Promise<void>((r) => (markReady = r))

  const write = viewerConnection(() => {
    const reconnected = opened
    opened = true
    markReady()
    for (const cb of openCbs) cb(reconnected)
  }, () => {
    for (const p of pending.values()) p.reject(new Error('connection lost'))
    pending.clear()
    if (opened) for (const cb of closeCbs) cb()
  }, msg => {
    if (msg instanceof Uint8Array) {
      const frame = decodePtyFrame(msg)
      for (const cb of listeners.get('pty:data') ?? []) cb(frame)
      return
    }
    if (msg.t === 'event') {
      for (const cb of listeners.get(msg.ch) ?? []) cb(msg.payload)
      return
    }
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.ok) p.resolve(msg.value)
    else p.reject(new Error(msg.error))
  })

  const invoke = (ch: string, arg?: unknown): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      if (!write({ t: 'invoke', id, ch, arg })) {
        pending.delete(id)
        reject(new Error('connection lost'))
      }
    })

  const send = (ch: string, arg: unknown): void => { write({ t: 'send', ch, arg }) }

  const on = (ch: string, cb: (payload: any) => void): (() => void) => {
    const set = listeners.get(ch) ?? new Set()
    set.add(cb)
    listeners.set(ch, set)
    return () => set.delete(cb)
  }

  const api: VideApi = {
    ...createApi(invoke, send, on),
    configOpen: async () => {},
    openInIde: async () => {},
    openFileInIde: async () => {},
    openExternal: async (target) => {
      window.open(target, '_blank', 'noopener,noreferrer')
    },
    pickDirectory: async () => null,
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
