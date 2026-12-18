export const PROTOCOL = 3

export type Signal =
  | { kind: 'offer' | 'answer'; attempt: string; sdp: string }
  | { kind: 'ice'; attempt: string; candidate: string; mid: string }
  | { kind: 'retry'; attempt: string }

// Only copy signaling fields across the Worker boundary.
export function readSignal(value: unknown): Signal | undefined {
  if (!value || typeof value !== 'object') return
  const { kind, attempt, sdp, candidate, mid } = value as Record<string, unknown>
  if (typeof attempt !== 'string' || !/^[a-f0-9-]{36}$/.test(attempt)) return
  if (kind === 'retry') return { kind, attempt }
  if (kind === 'ice' && typeof mid === 'string' && /^\d{1,5}$/.test(mid) &&
    typeof candidate === 'string' && candidate.startsWith('candidate:') && candidate.length <= 2048) {
    return { kind, attempt, candidate, mid }
  }
  if ((kind === 'offer' || kind === 'answer') && typeof sdp === 'string' &&
    sdp.length <= 32768 && sdp.startsWith('v=0') && /^m=application /m.test(sdp) && !/^m=(?!application )/m.test(sdp)) {
    return { kind, attempt, sdp }
  }
}
