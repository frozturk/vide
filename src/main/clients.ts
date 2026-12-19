type Sink = (channel: string, payload: unknown) => void

export const DESKTOP = 'desktop'

const sinks = new Map<string, Sink>()

export function registerClient(id: string, sink: Sink): void {
  sinks.set(id, sink)
}

export function unregisterClient(id: string): void {
  sinks.delete(id)
}

export function post(clientId: string, channel: string, payload: unknown): boolean {
  const sink = sinks.get(clientId)
  if (!sink) return false
  try {
    sink(channel, payload)
    return true
  } catch {
    return false
  }
}

export function broadcastTo(channel: string, payload: unknown, accepts: (id: string) => boolean): void {
  for (const id of sinks.keys()) if (accepts(id)) post(id, channel, payload)
}

export function broadcast(channel: string, payload: unknown, except?: string): void {
  broadcastTo(channel, payload, (id) => id !== except)
}
