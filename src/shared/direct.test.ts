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
})

it('bounds retries on a blocked network and allows a manual restart', () => {
  const { direct, command, state } = connection(true)
  for (let i = 0; i < 3; i++) {
    direct.event({ t: 'failed' })
    vi.advanceTimersByTime(60000)
  }
  expect(command.mock.calls.map(([cmd]) => cmd.t)).toEqual(['start', 'retry', 'retry'])
  expect(state).toHaveBeenLastCalledWith({ status: 'failed' })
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
