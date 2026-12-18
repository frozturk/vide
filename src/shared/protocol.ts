export const PROTOCOL = 5

export type Signal =
  | { kind: 'request-offer' }
  | { kind: 'offer' | 'answer'; attempt: string; sdp: string }
  | { kind: 'ice'; attempt: string; candidate: string; mid: string }
  | { kind: 'retry'; attempt: string }

// Only copy signaling fields across the Worker boundary.
export function readSignal(value: unknown): Signal | undefined {
  if (!value || typeof value !== 'object') return
  const kind = 'kind' in value ? value.kind : undefined
  if (kind === 'request-offer') return { kind }
  const attempt = 'attempt' in value ? value.attempt : undefined
  if (!isSession(attempt)) return
  if (kind === 'retry') return { kind, attempt }
  const mid = 'mid' in value ? value.mid : undefined
  const candidate = 'candidate' in value ? value.candidate : undefined
  if (
    kind === 'ice' &&
    typeof mid === 'string' &&
    /^\d{1,5}$/.test(mid) &&
    typeof candidate === 'string' &&
    candidate.startsWith('candidate:') &&
    candidate.length <= 2048
  ) {
    return { kind, attempt, candidate, mid }
  }
  const sdp = 'sdp' in value ? value.sdp : undefined
  if (
    (kind === 'offer' || kind === 'answer') &&
    typeof sdp === 'string' &&
    sdp.length <= 32768 &&
    sdp.startsWith('v=0') &&
    /^m=application /m.test(sdp) &&
    !/^m=(?!application )/m.test(sdp)
  ) {
    return { kind, attempt, sdp }
  }
}

export const isDeviceId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const isSession = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)

export interface Member {
  id: string
  name: string
  role: 'desktop' | 'viewer'
  session: string
  invited: boolean
  granted: boolean
}
type RoutedSignal = { t: 'signal'; from: string; signal: Signal }
type Close = { t: 'close'; id: string }
export type ToHost =
  RoutedSignal | Close | { t: 'open'; id: string; viewer: string } | { t: 'peers'; session: string; peers: Member[] }
export type ToViewer = RoutedSignal | { t: 'welcome'; id: string; stream: string; session: string }
export type FromHost = Close | { t: 'access'; ids: string[] } | { t: 'signal'; to: string; signal: Signal }
export type FromViewer = { t: 'signal'; signal: Signal }

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}
function member(value: unknown): value is Member {
  return (
    record(value) &&
    isDeviceId(value.id) &&
    typeof value.name === 'string' &&
    (value.role === 'viewer' || value.role === 'desktop') &&
    (value.session === '' || isSession(value.session)) &&
    typeof value.invited === 'boolean' &&
    typeof value.granted === 'boolean'
  )
}
function routed(msg: Record<string, unknown>): RoutedSignal | undefined {
  const signal = msg.t === 'signal' && readSignal(msg.signal)
  if (signal && isSession(msg.from)) return { t: 'signal', from: msg.from, signal }
}

export function readToHost(msg: unknown): ToHost | undefined {
  if (!record(msg)) return
  const { t, session, peers, id, viewer } = msg
  if (t === 'peers' && isSession(session) && Array.isArray(peers) && peers.every(member)) return { t, session, peers }
  if (t === 'open' && isSession(id) && isDeviceId(viewer)) return { t, id, viewer }
  if (t === 'close' && isSession(id)) return { t, id }
  return routed(msg)
}
export function readToViewer(msg: unknown): ToViewer | undefined {
  if (!record(msg)) return
  const { t, id, stream, session } = msg
  if (t === 'welcome' && isDeviceId(id) && isSession(stream) && isSession(session)) return { t, id, stream, session }
  return routed(msg)
}
export function readFromViewer(msg: unknown): FromViewer | undefined {
  const signal = record(msg) && msg.t === 'signal' && readSignal(msg.signal)
  if (signal) return { t: 'signal', signal }
}
export function readFromHost(msg: unknown): FromHost | undefined {
  if (!record(msg)) return
  const { t, id, ids, to } = msg
  if (t === 'access' && Array.isArray(ids) && ids.every(isDeviceId)) return { t, ids }
  if (t === 'close' && isSession(id)) return { t, id }
  const signal = t === 'signal' && readSignal(msg.signal)
  if (signal && isSession(to)) return { t: 'signal', to, signal }
}
