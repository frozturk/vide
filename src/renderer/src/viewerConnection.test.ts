import { afterEach, expect, it, vi } from 'vitest'
import { PROTOCOL } from '../../shared/protocol'
import { viewerConnection, type ViewerOverlay } from './viewerConnection'

function connect(ping: Promise<Response>) {
  vi.useFakeTimers()
  const events = new EventTarget()
  vi.stubGlobal('window', events)
  vi.stubGlobal('document', events)
  vi.stubGlobal('location', { href: 'https://vide.example/i/host/', pathname: '/i/host/', replace: vi.fn() })
  vi.stubGlobal(
    'fetch',
    vi.fn(() => ping)
  )
  const sockets: { onclose(event: { code: number }): void }[] = []
  vi.stubGlobal(
    'WebSocket',
    class {
      onclose!: (event: { code: number }) => void
      constructor() {
        sockets.push(this)
      }
    }
  )
  const render = vi.fn<ViewerOverlay>()
  viewerConnection(render, vi.fn(), vi.fn(), vi.fn())
  sockets[0].onclose({ code: 1006 })
  return { sockets, events, render }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const version = (protocol: number) =>
  new Response(null, { status: 204, headers: { 'x-vide-protocol': String(protocol) } })

it('stops reconnecting and requests a reload when an open tab uses the wrong protocol', async () => {
  const { sockets, events, render } = connect(Promise.resolve(version(PROTOCOL + 1)))
  await vi.advanceTimersByTimeAsync(0)
  expect(render.mock.lastCall?.[0].status).toBe('incompatible')
  events.dispatchEvent(new Event('online'))
  events.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(30000)
  expect(sockets).toHaveLength(1)
})

it('keeps the viewer mounted while a replacement host restores its grants', async () => {
  const { sockets } = connect(Promise.resolve(new Response(null, { status: 503 })))
  await vi.advanceTimersByTimeAsync(1000)
  expect(location.replace).not.toHaveBeenCalled()
  expect(sockets).toHaveLength(2)
})

it('retries transient failures on a compatible host', async () => {
  const { sockets } = connect(Promise.resolve(version(PROTOCOL)))
  await vi.advanceTimersByTimeAsync(1000)
  expect(sockets).toHaveLength(2)
})

it('ignores a delayed version check after a manual retry', async () => {
  let finish!: (response: Response) => void
  const { sockets, render } = connect(new Promise((resolve) => (finish = resolve)))
  render.mock.lastCall![1].retry()
  finish(version(PROTOCOL + 1))
  await vi.advanceTimersByTimeAsync(0)
  expect(sockets).toHaveLength(2)
  expect(render.mock.lastCall?.[0].status).toBe('reconnecting')
})
