type Sink = (channel: string, payload: unknown) => void

export const DESKTOP = 'desktop'

const sinks = new Map<string, Sink>()

export function batchOutput(send: Sink, delay = 16): Sink {
  const output = new Map<string, string>()
  let timer: NodeJS.Timeout | undefined
  const flush = (): void => {
    clearTimeout(timer)
    timer = undefined
    for (const [agentId, data] of output) send('pty:data', { agentId, data })
    output.clear()
  }
  return (channel, payload) => {
    if (channel !== 'pty:data') {
      flush()
      return send(channel, payload)
    }
    if (!timer) {
      timer = setTimeout(flush, delay)
      return send(channel, payload)
    }
    const { agentId, data } = payload as { agentId: string; data: string }
    output.set(agentId, (output.get(agentId) ?? '') + data)
  }
}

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
