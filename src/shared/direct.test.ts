import { RtcLink, type RtcEvent } from './rtc'
import { afterEach, expect, it, vi } from 'vitest'
import { Direct } from './direct'

function connection(offerer: boolean) {
  vi.useFakeTimers()
  const command = vi.fn()
  const state = vi.fn()
  const receive = vi.fn()
  const direct = new Direct({
    identity: { key: 'local', pin: vi.fn(), sign: vi.fn(), remember: vi.fn() },
    local: { id: 'one', session: 'local' },
    remote: { id: 'two', session: 'remote' },
    command,
    state,
    receive,
    signal: vi.fn()
  })
  direct.start(offerer)
  return { direct, command, state, receive }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps retrying with capped backoff while the peer answers', () => {
  const { direct, command } = connection(true)
  for (const delay of [500, 2000, 4000, 8000, 16000, 30000, 30000]) {
    command.mockClear()
    direct.event({ t: 'failed' })
    vi.advanceTimersByTime(delay - 1)
    expect(command).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(command).toHaveBeenCalledExactlyOnceWith({ t: 'retry' })
  }
  direct.close()
})

it('stops retrying when the peer closed the link and allows a manual restart', () => {
  const { direct, command, state } = connection(true)
  for (const t of ['failed', 'unanswered', 'unanswered'] as const) {
    direct.event({ t })
    vi.advanceTimersByTime(60000)
  }
  expect(command.mock.calls.map(([cmd]) => cmd.t)).toEqual(['start', 'retry', 'retry'])
  expect(state).toHaveBeenLastCalledWith({ status: 'failed', reason: 'no-answer' })
  direct.retry()
  expect(command).toHaveBeenCalledTimes(4)
  direct.event({ t: 'failed' })
  direct.close()
  vi.runAllTimers()
  expect(command).toHaveBeenLastCalledWith({ t: 'close' })
})

it('leaves automatic retries to the offerer and discards late events after rejection', () => {
  const { direct, command, state, receive } = connection(false)
  direct.event({ t: 'failed' })
  vi.runAllTimers()
  expect(command).toHaveBeenCalledTimes(1)
  direct.reject('changed')
  direct.retry()
  direct.reject()
  direct.event({ t: 'reset' })
  direct.event({ t: 'data', body: { t: 'event' } })
  expect(command).toHaveBeenCalledTimes(2)
  expect(state).toHaveBeenLastCalledWith({ status: 'changed' })
  expect(receive).not.toHaveBeenCalled()
})

it('cancels the handshake deadline when the transport resets', () => {
  const { direct, state } = connection(false)
  direct.event({ t: 'open', local: 'a', remote: 'b', token: 'first' })
  direct.event({ t: 'reset' })
  vi.advanceTimersByTime(16000)
  expect(state).toHaveBeenLastCalledWith({ status: 'connecting' })
  direct.event({ t: 'open', local: 'a', remote: 'c', token: 'second' })
  vi.advanceTimersByTime(16000)
  expect(state).toHaveBeenLastCalledWith({ status: 'rejected' })
})

it('requests a fresh offer on manual retry even when the answerer never saw the original offer', async () => {
  vi.useFakeTimers()
  const signals: RtcEvent[] = []
  const link = new RtcLink(false, (event) => signals.push(event))
  link.run({ t: 'start', offerer: false, requestOffer: false })
  await vi.advanceTimersByTimeAsync(15001)
  expect(signals).toEqual([{ t: 'reset' }, { t: 'failed' }])
  link.run({ t: 'retry' })
  await vi.advanceTimersByTimeAsync(0)
  expect(signals.at(-1)).toEqual({ t: 'signal', signal: { kind: 'request-offer' } })
  link.run({ t: 'close' })
})

it('distinguishes an unanswered offer from a timeout after the peer answered', async () => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'RTCPeerConnection',
    class {
      localDescription?: RTCSessionDescriptionInit
      remoteDescription?: RTCSessionDescriptionInit
      createDataChannel() {
        return {}
      }
      createOffer() {
        return { type: 'offer', sdp: 'local' }
      }
      setLocalDescription(description: RTCSessionDescriptionInit) {
        this.localDescription = description
      }
      setRemoteDescription(description: RTCSessionDescriptionInit) {
        this.remoteDescription = description
      }
      close() {}
    }
  )
  const events: RtcEvent[] = []
  const link = new RtcLink(true, (event) => events.push(event))
  link.run({ t: 'start', offerer: true, requestOffer: false })
  await vi.advanceTimersByTimeAsync(15000)
  expect(events.at(-1)).toEqual({ t: 'unanswered' })

  link.run({ t: 'retry' })
  await vi.advanceTimersByTimeAsync(0)
  const offer = events.at(-1)
  if (offer?.t !== 'signal' || offer.signal.kind !== 'offer') throw new Error('Expected a new offer')
  link.run({ t: 'signal', signal: { kind: 'answer', attempt: offer.signal.attempt, sdp: 'remote' } })
  await vi.advanceTimersByTimeAsync(15000)
  expect(events.at(-1)).toEqual({ t: 'failed' })
  link.run({ t: 'close' })
})
