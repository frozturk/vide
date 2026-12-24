import { afterEach, expect, it, vi } from 'vitest'
import { batchOutput } from './clients'

afterEach(() => {
  vi.useRealTimers()
})

it('sends the first output immediately and combines the rest of a burst per terminal', () => {
  vi.useFakeTimers()
  const send = vi.fn()
  const sink = batchOutput(send)
  const data = (agentId: string, data: string) => sink('pty:data', { agentId, data })
  data('a', '1')
  expect(send).toHaveBeenCalledExactlyOnceWith('pty:data', { agentId: 'a', data: '1' })
  data('a', '2')
  data('b', 'x')
  data('a', '3')
  expect(send).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(16)
  expect(send.mock.calls.slice(1)).toEqual([
    ['pty:data', { agentId: 'a', data: '23' }],
    ['pty:data', { agentId: 'b', data: 'x' }]
  ])
  data('a', '4')
  expect(send).toHaveBeenLastCalledWith('pty:data', { agentId: 'a', data: '4' })
})

it('delivers buffered output before an exit', () => {
  vi.useFakeTimers()
  const send = vi.fn()
  const sink = batchOutput(send)
  sink('pty:data', { agentId: 'a', data: '1' })
  sink('pty:data', { agentId: 'a', data: 'last' })
  sink('pty:exit', { agentId: 'a', exitCode: 0 })
  vi.advanceTimersByTime(100)
  expect(send.mock.calls.map(([channel]) => channel)).toEqual(['pty:data', 'pty:data', 'pty:exit'])
  expect(send.mock.calls[1][1]).toEqual({ agentId: 'a', data: 'last' })
})
