import { expect, it, vi } from 'vitest'
import { Frames } from './rtcFrames'

function wire(limit = 16384) {
  const sent: ArrayBuffer[] = []
  const channel = {
    bufferedAmount: 0,
    send(value: ArrayBuffer) {
      sent.push(value)
    }
  }
  return {
    frames: new Frames(channel, limit, () => {
      throw new Error()
    }),
    channel,
    sent
  }
}

it('resumes ordered JSON and binary messages after backpressure, including split Unicode', () => {
  const { frames, channel, sent } = wire(101)
  channel.bufferedAmount = 2 ** 20
  const msg = { t: 'result', value: '🌍'.repeat(20000) }
  const bytes = new Uint8Array(256 * 1024).fill(252)
  frames.write(msg)
  frames.write(bytes)
  expect(sent).toHaveLength(0)
  channel.bufferedAmount = 0
  vi.useFakeTimers()
  try {
    frames.flush()
    vi.runAllTimers()
  } finally {
    vi.useRealTimers()
  }
  expect(sent.every((part) => part.byteLength <= 101)).toBe(true)
  const output = sent.map((part) => frames.read(part, true)).filter(Boolean)
  expect(output[0]).toEqual(msg)
  expect(Buffer.from(output[1] as Uint8Array).equals(bytes)).toBe(true)
  expect(output).toHaveLength(2)
})

it('bounds allocations before authentication and rejects malformed frames', () => {
  const { frames } = wire()
  expect(() => frames.read(new ArrayBuffer(16385), true)).toThrow()
  expect(() => frames.read(Uint8Array.of(0, 0, 0, 16, 0, 1).buffer, false)).toThrow()
  expect(() => frames.read(Uint8Array.of(0, 255, 255, 255, 255, 1).buffer, true)).toThrow()
  expect(() => frames.read(Uint8Array.of(0, 0, 0, 0, 1, 1, 2).buffer, true)).toThrow()
})

it('rejects an oversized RPC result and continues delivering other messages', () => {
  const { frames, sent } = wire()
  const encode = vi.spyOn(TextEncoder.prototype, 'encode').mockReturnValueOnce(new Uint8Array(64 * 1024 * 1024 + 1))
  try {
    frames.write({ t: 'result', id: 8, ok: true, value: 'large diff' })
    frames.write({ t: 'event', ch: 'state:changed' })
    expect(sent.map((part) => frames.read(part, true))).toEqual([
      { t: 'result', id: 8, ok: false, error: expect.stringContaining('too large') },
      { t: 'event', ch: 'state:changed' }
    ])
  } finally {
    encode.mockRestore()
  }
})
