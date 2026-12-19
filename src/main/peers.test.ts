import { afterEach, expect, it, vi } from 'vitest'
import type { PairOptions } from '../shared/pairing'
import type { RtcCommand, RtcEvent } from '../shared/rtc'
import type { Member } from '../shared/protocol'
import { peerConnections } from './peers'
import { rtcView } from './rtc'

vi.mock('./rtc', () => ({ rtcView: vi.fn() }))
vi.mock('./deviceKeys', () => ({ desktopKeys: vi.fn() }))
vi.mock('./web', () => ({ allowPush: vi.fn(), openRemoteClient: vi.fn() }))
vi.mock('../shared/pairing', () => ({
  Pairing: class {
    constructor(private options: PairOptions) {}
    open() {
      this.options.state({ status: 'direct' })
    }
    close() {}
  }
}))

const desktop: Member = { id: 'b', role: 'desktop', name: 'Desktop', session: 'remote', invited: true, granted: false }
const viewer: Member = { id: 'c', role: 'viewer', name: 'Viewer', session: '', invited: false, granted: true }
const open: RtcEvent = { t: 'open', token: 'channel', local: 'local', remote: 'remote' }

function setup(members: Member[], id = 'a') {
  vi.useFakeTimers()
  const reconnect = vi.fn()
  const command = vi.fn<(target: string, cmd: RtcCommand) => void>()
  const link = vi.fn()
  vi.mocked(rtcView).mockImplementation(() => ({ command, close: vi.fn() }))
  const peers = peerConnections(
    { base: 'https://relay.example', id, secret: '', key: '', privateKey: '' },
    { scope: vi.fn(), roster: (_, __, permit) => permit?.([viewer.id]), receive: vi.fn(), link },
    vi.fn(),
    reconnect,
    vi.fn()
  )
  function join() {
    const first = command.mock.calls.length
    peers.handle({ t: 'peers', session: crypto.randomUUID(), peers: members })
    if (members.includes(viewer)) peers.handle({ t: 'open', id: 'stream', viewer: viewer.id })
    const emit = vi.mocked(rtcView).mock.lastCall![0]
    return (event: RtcEvent, index = 0) => emit(command.mock.calls[first + index][0], event)
  }
  return { ...peers, join, reconnect, command, link }
}

afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

function exhaust(
  emit: (event: RtcEvent) => void,
  first: RtcEvent = { t: 'unanswered' },
  last: RtcEvent = { t: 'unanswered' }
) {
  emit({ t: 'failed' })
  vi.advanceTimersByTime(2000)
  emit(first)
  vi.advanceTimersByTime(4000)
  emit(last)
}

it('refreshes signaling once after losing a verified desktop and exhausting both retries', () => {
  const { join, leave, reconnect, command, link } = setup([desktop])
  const emit = join()
  emit(open)
  exhaust(emit)
  expect(command.mock.calls.map(([, cmd]) => cmd.t)).toEqual(['start', 'retry', 'retry'])
  expect(reconnect).toHaveBeenCalledOnce()

  leave()
  const next = join()
  exhaust(next)
  vi.runAllTimers()
  expect(reconnect).toHaveBeenCalledOnce()
  expect(link).toHaveBeenLastCalledWith(desktop.id, desktop.session, { status: 'failed', reason: 'no-answer' })
  next(open)
  exhaust(next)
  expect(reconnect).toHaveBeenCalledTimes(2)
})

it.each([
  ['failed', 'unanswered'],
  ['unanswered', 'failed'],
  ['failed', 'failed']
] as const)('leaves signaling alone when retries end in %s then %s', (first, last) => {
  const { join, reconnect } = setup([desktop])
  const emit = join()
  emit(open)
  exhaust(emit, { t: first }, { t: last })
  expect(reconnect).not.toHaveBeenCalled()
})

it('preserves a concurrent viewer when a desktop fails', () => {
  const { join, reconnect } = setup([desktop, viewer])
  const emit = join()
  emit(open)
  emit(open, 1)
  exhaust(emit)
  expect(reconnect).not.toHaveBeenCalled()
})

it('keeps viewer retries local to the viewer', () => {
  const { join, reconnect } = setup([viewer])
  const emit = join()
  emit(open)
  exhaust(emit)
  expect(reconnect).not.toHaveBeenCalled()
})

it('leaves automatic signaling recovery to the offering desktop', () => {
  const { join, reconnect, command } = setup([desktop], 'z')
  const emit = join()
  emit(open)
  exhaust(emit)
  expect(command).toHaveBeenCalledOnce()
  expect(reconnect).not.toHaveBeenCalled()
})
