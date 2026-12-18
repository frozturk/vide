import type { Terminal } from '@xterm/xterm'

// A reattached viewer receives a reset even when the shell was idle.
// Restore only positions whose text survived the reset and any reflow.
export function writeReplay(term: Terminal, data: Uint8Array, done?: () => void) {
  const { viewportY, baseY, type } = term.buffer.active
  const cols = term.cols
  const line = () => term.buffer.active.getLine(viewportY)?.translateToString(true)
  const anchor = viewportY < baseY ? line() : undefined
  const selection = term.getSelectionPosition()
  const text = selection && term.getSelection()
  term.write(data, () => {
    if (term.cols === cols && term.buffer.active.type === type) {
      if (anchor !== undefined && line() === anchor) term.scrollToLine(viewportY)
      if (selection && text && !term.hasSelection()) {
        const { start, end } = selection
        if (end.y < term.buffer.active.length) {
          term.select(start.x, start.y, (end.y - start.y) * cols + end.x - start.x)
          if (term.getSelection() !== text) term.clearSelection()
        }
      }
    }
    done?.()
  })
}
