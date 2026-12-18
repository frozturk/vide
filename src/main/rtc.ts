import { WebContentsView } from 'electron'
import { join } from 'path'
import type { RtcCommand, RtcEvent } from '../shared/rtc'

export function rtcView(onEvent: (id: string, event: RtcEvent) => void, failed: () => void) {
  const view = new WebContentsView({ webPreferences: {
    preload: join(__dirname, '../preload/rtc.js'), partition: 'vide-rtc',
    contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false
  } })
  const wc = view.webContents
  let closed = false
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', e => e.preventDefault())
  wc.on('render-process-gone', () => { if (!closed) failed() })
  wc.ipc.on('rtc:event', (e, id, event) => {
    if (!closed && e.sender === wc && e.senderFrame === wc.mainFrame) onEvent(id, event)
  })
  const dev = process.env.ELECTRON_RENDERER_URL
  const loaded = dev ? wc.loadURL(new URL('/rtc.html', dev).href) : wc.loadFile(join(__dirname, '../renderer/rtc.html'))
  void loaded.catch(() => { if (!closed) failed() })
  return {
    command(id: string, cmd: RtcCommand) {
      void loaded.then(() => {
        if (!closed && !wc.isDestroyed()) wc.send('rtc:command', id, cmd)
      }).catch(() => { if (!closed) failed() })
    },
    close() {
      closed = true
      if (!wc.isDestroyed()) view.webContents.close()
    }
  }
}
