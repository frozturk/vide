import { ipcMain, type BrowserWindow } from 'electron'
import { channels, type Channel, type Handlers, type Sends } from '../shared/channels'
import { resolveTerminalRead } from './chatRuntime'
import { broadcast, DESKTOP } from './clients'
import { browserHandlers } from './ipc/browser'
import { chatHandlers } from './ipc/chat'
import { desktopHandlers } from './ipc/desktop'
import { gitHandlers } from './ipc/git'
import { workspacesHandlers } from './ipc/workspaces'
import { resizePty, viewPty, writePty } from './pty'

const senders: { [K in keyof Sends]: (arg: Sends[K], client: string) => void } = {
  'pty:input': (p, client) => writePty(client, p.agentId, p.data),
  'pty:resize': (p, client) => resizePty(client, p.agentId, p.cols, p.rows),
  'pty:view': (p, client) => viewPty(client, p.agentId, p.replay === true)
}

// Dispatch is the only untyped boundary shared by Electron and WebRTC.
export function wireIpc(win: BrowserWindow) {
  const handlers: Handlers = {
    ...browserHandlers(), ...chatHandlers(), ...desktopHandlers(win), ...gitHandlers(), ...workspacesHandlers()
  }
  async function invoke(channel: string, arg: unknown, client: string) {
    if (!Object.hasOwn(handlers, channel)) throw new Error('Unknown channel: ' + channel)
    const key = channel as Channel
    const result = await handlers[key](arg as never, client)
    const event = channels[key].event
    if (event) broadcast(event, null, client)
    return result
  }
  function send(channel: string, arg: unknown, client: string) {
    if (Object.hasOwn(senders, channel)) senders[channel as keyof Sends](arg as never, client)
  }
  ipcMain.on('chat:terminalResult', (e, { id, snapshot }) => {
    if (e.sender === win.webContents) resolveTerminalRead(id, snapshot)
  })
  for (const channel of Object.keys(handlers)) {
    ipcMain.handle(channel, (e, arg) => {
      if (e.sender !== win.webContents) throw new Error('Invalid IPC sender')
      return invoke(channel, arg, DESKTOP)
    })
  }
  for (const channel of Object.keys(senders)) {
    ipcMain.on(channel, (e, arg) => { if (e.sender === win.webContents) send(channel, arg, DESKTOP) })
  }
  return { invoke, send, blocked: new Set(Object.keys(channels).filter(key => channels[key as Channel].local)) }
}
