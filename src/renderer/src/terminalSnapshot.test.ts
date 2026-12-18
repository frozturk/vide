import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { terminalSnapshot } from './terminalSnapshot'

it('reads plain text from the current screen and scrollback without moving the viewport', async () => {
  const term = new Terminal({ allowProposedApi: true, rows: 3, cols: 40 })
  try {
    await new Promise<void>((done) => term.write('first\r\nsecond\r\n\x1b[31mred\x1b[0m\r\nlast', done))
    term.scrollToTop()
    const position = term.buffer.active.viewportY
    expect(terminalSnapshot(term.buffer.active)).toEqual({ lines: ['first', 'second', 'red', 'last'], clipped: false })
    expect(term.buffer.active.viewportY).toBe(position)
    await new Promise<void>((done) => term.write('\x1b[?1049h\x1b[Halt', done))
    expect(terminalSnapshot(term.buffer.active).lines).toEqual(['alt'])
  } finally {
    term.dispose()
  }
})

it('bounds large terminal snapshots and preserves the latest lines', () => {
  const snapshot = terminalSnapshot({ length: 5000, getLine: (i) => ({ translateToString: () => String(i) }) })
  expect(snapshot.clipped).toBe(true)
  expect(snapshot.lines).toHaveLength(1000)
  expect(snapshot.lines[0]).toBe('4000')
  expect(snapshot.lines.at(-1)).toBe('4999')
})
