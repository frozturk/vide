import { describe, expect, it } from 'vitest'
import { decodePtyFrame, encodePtyFrame } from './ptyFrame'

describe('pty frames', () => {
  it('drops incomplete frames on both remote clients', () => {
    for (const frame of [[], [0, 1], [1, 65], [3, 65, 66]]) expect(decodePtyFrame(new Uint8Array(frame))).toBeNull()
    expect(() => encodePtyFrame('a'.repeat(256), new Uint8Array([1]))).toThrow()
  })

  it('round-trips agent id and output bytes', () => {
    const frame = encodePtyFrame(
      '0657575f-6f88-488b-9365-f0d52292a855',
      new TextEncoder().encode('\x1b[31mhé ✓\x1b[0m')
    )
    const { agentId, data } = decodePtyFrame(frame)!
    expect(agentId).toBe('0657575f-6f88-488b-9365-f0d52292a855')
    expect(new TextDecoder().decode(data)).toBe('\x1b[31mhé ✓\x1b[0m')
  })
})
