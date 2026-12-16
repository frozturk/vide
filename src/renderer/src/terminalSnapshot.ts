import type { TerminalSnapshot } from '../../shared/types'

interface BufferView {
  length: number
  getLine(index: number): { translateToString(trimRight: boolean): string } | undefined
}

// Read the tail of the active buffer, even if the user scrolled up. Alternate
// screen applications expose just their current screen.
export function terminalSnapshot(buffer: BufferView): TerminalSnapshot {
  const lines: string[] = []
  let remaining = 128000
  for (let i = buffer.length - 1; i >= 0; i--) {
    const text = buffer.getLine(i)?.translateToString(true) ?? ''
    if (!lines.length && !text) continue
    if (lines.length === 1000 || text.length > remaining) return { lines: lines.reverse(), clipped: true }
    lines.push(text)
    remaining -= text.length
  }
  return { lines: lines.reverse(), clipped: false }
}
