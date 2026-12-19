import { WebContentsView } from 'electron'
import { join } from 'path'
import type { RtcCommand, RtcEvent } from '../shared/rtc'

import { parsePacket } from '../shared/pairing'
import { readSignal } from '../shared/protocol'

function readEvent(value: unknown): RtcEvent | undefined {
  try {
    const { t, signal, body, token, local, remote } = parsePacket(value)
    switch (t) {
      case 'signal': {
        const parsed = readSignal(signal)
        if (parsed) return { t, signal: parsed }
        break
      }
      case 'data':
        return { t, body: body instanceof Uint8Array ? body : parsePacket(body) }
      case 'open':
        if (typeof token === 'string' && typeof local === 'string' && typeof remote === 'string')
          return { t, token, local, remote }
        break
      case 'reset':
      case 'failed':
      case 'unanswered':
      case 'recovering':
      case 'recovered':
        return { t }
    }
  } catch {
    // Drop malformed messages from the RTC renderer.
  }
}

export function rtcView(onEvent: (id: string, event: RtcEvent) => void, failed: () => void) {
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, '../preload/rtc.js'),
      partition: 'vide-rtc',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  const wc = view.webContents
  let closed = false
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.on('render-process-gone', () => {
    if (!closed) failed()
  })
  wc.ipc.on('rtc:event', (e, id, event) => {
    if (closed || e.sender !== wc || e.senderFrame !== wc.mainFrame || typeof id !== 'string') return
    const parsed = readEvent(event)
    if (parsed) onEvent(id, parsed)
  })
  const dev = process.env.ELECTRON_RENDERER_URL
  const loaded = dev ? wc.loadURL(new URL('/rtc.html', dev).href) : wc.loadFile(join(__dirname, '../renderer/rtc.html'))
  void loaded.catch(() => {
    if (!closed) failed()
  })
  return {
    command(id: string, cmd: RtcCommand) {
      void loaded
        .then(() => {
          if (!closed && !wc.isDestroyed()) wc.send('rtc:command', id, cmd)
        })
        .catch(() => {
          if (!closed) failed()
        })
    },
    close() {
      closed = true
      if (!wc.isDestroyed()) view.webContents.close()
    }
  }
}
