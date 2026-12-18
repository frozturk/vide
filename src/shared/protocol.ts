export const PROTOCOL = 4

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
  if (typeof attempt !== 'string' || !/^[a-f0-9-]{36}$/.test(attempt)) return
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
