import { EventEmitter } from 'events'
import { networkInterfaces } from 'os'
import { powerMonitor } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectRelay, setRelayGroup, type RelayGroup } from './relay'

const fixture = vi.hoisted(() => ({ sockets: [] as any[], leave: vi.fn() }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('events')
  return { powerMonitor: new EventEmitter() }
})
vi.mock('os', async (original) => ({ ...(await original<typeof import('os')>()), networkInterfaces: vi.fn() }))
vi.mock('./peers', () => ({ peerConnections: () => ({ handle: vi.fn(), leave: fixture.leave }) }))
vi.mock('ws', async () => {
  const { EventEmitter } = await import('events')
  return {
    WebSocket: class extends EventEmitter {
      static CONNECTING = 0
      static OPEN = 1
      readyState = 0
      send = vi.fn()
      constructor() {
        super()
        fixture.sockets.push(this)
      }
      terminate() {
        this.drop()
      }
      drop(code = 1006) {
        this.readyState = 3
        this.emit('close', code)
      }
    }
  }
})

const address = (value: string) =>
  vi.mocked(networkInterfaces).mockReturnValue({ en0: [{ address: value, internal: false } as any] })
const last = () => fixture.sockets.at(-1)
const open = () => {
  last().readyState = 1
  last().emit('open')
}
const pong = () => last().emit('message', Buffer.from('pong'), false)
let disconnect: () => void

beforeEach(() => {
  vi.useFakeTimers()
  fixture.sockets = []
  address('10.0.0.1')
  setRelayGroup({ scope: vi.fn() } as unknown as RelayGroup)
  disconnect = connectRelay({ base: 'https://relay.example', id: 'a', secret: '', key: '', privateKey: '' }, vi.fn())
})
afterEach(() => {
  disconnect()
  setRelayGroup(undefined)
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('keeps an answering socket and replaces a silent one within one heartbeat', () => {
  open()
  vi.advanceTimersByTime(10000)
  pong()
  vi.advanceTimersByTime(9000)
  expect(fixture.sockets).toHaveLength(1)
  vi.advanceTimersByTime(6001)
  expect(fixture.sockets).toHaveLength(2)
})

it.each([
  ['wake', () => (powerMonitor as unknown as EventEmitter).emit('resume')],
  [
    'a network change',
    () => {
      address('10.0.0.2')
      vi.advanceTimersByTime(2000)
    }
  ]
])('checks the socket after %s', (_, trigger) => {
  open()
  trigger()
  expect(last().send).toHaveBeenCalledWith('ping')
  pong()
  vi.advanceTimersByTime(3000)
  expect(fixture.sockets).toHaveLength(1)
  address('10.0.0.3')
  vi.advanceTimersByTime(5000)
  expect(fixture.sockets).toHaveLength(2)
})

it('backs off until a socket answers and cuts the wait short on wake', () => {
  for (const delay of [0, 1000, 2000, 4000, 8000, 10000, 10000]) {
    const count = fixture.sockets.length
    open()
    last().drop()
    if (delay) {
      vi.advanceTimersByTime(delay - 1)
      expect(fixture.sockets).toHaveLength(count)
    }
    vi.advanceTimersByTime(1)
    expect(fixture.sockets).toHaveLength(count + 1)
  }
  const count = fixture.sockets.length
  last().drop()
  powerMonitor.emit('resume')
  expect(fixture.sockets).toHaveLength(count + 1)
  vi.advanceTimersByTime(10000)
  expect(fixture.sockets).toHaveLength(count + 1)
})

it('replaces a handshake that was pending during sleep', () => {
  powerMonitor.emit('resume')
  vi.advanceTimersByTime(1)
  expect(fixture.sockets).toHaveLength(2)
})

it.each([4001, 4002])('stays disconnected after close code %s', (code) => {
  open()
  last().drop(code)
  powerMonitor.emit('resume')
  address('10.0.0.2')
  vi.advanceTimersByTime(60000)
  expect(fixture.sockets).toHaveLength(1)
  expect(powerMonitor.listenerCount('resume')).toBe(0)
})
