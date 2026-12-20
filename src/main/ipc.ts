import { ipcMain, type BrowserWindow } from 'electron'
import { z } from 'zod'
import { channels, hasKey, parseInput, sends, type Channel, type Handlers, type Sends } from '../shared/channels'
import { resolveTerminalRead } from './chatRuntime'
import { broadcast, DESKTOP } from './clients'
import { browserHandlers } from './ipc/browser'
import { chatHandlers } from './ipc/chat'
import { desktopHandlers } from './ipc/desktop'
import { gitHandlers } from './ipc/git'
import { workspacesHandlers } from './ipc/workspaces'
import { fileShares, resizePty, syncPtyMetadata, viewPty, writePty } from './pty'

const senders: { [K in keyof Sends]: (arg: Sends[K], client: string) => void } = {
  'pty:input': (p, client) => writePty(client, p.agentId, p.data),
  'pty:resize': (p, client) => resizePty(client, p.agentId, p.cols, p.rows),
  'pty:sync': (_, client) => syncPtyMetadata(client),
  'pty:view': (p, client) => viewPty(client, p.agentId)
}

const terminalResult = z.object({
  id: z.string(),
  snapshot: z.object({ lines: z.string().array(), clipped: z.boolean() }).nullable()
})
const sendParsers: { [K in keyof Sends]: z.ZodType<Sends[K]> } = sends
export function wireIpc(win: BrowserWindow) {
  const handlers: Handlers = {
    'shares:read': ({ id, offset }, client) => fileShares.read(client, id, offset),
    ...browserHandlers(),
    ...chatHandlers(),
    ...desktopHandlers(win),
    ...gitHandlers(),
    ...workspacesHandlers()
  }
  async function dispatch<K extends Channel>(key: K, arg: unknown, client: string) {
    const result = await handlers[key](parseInput(key, arg), client)
    const event = channels[key].event
    if (event) broadcast(event, null, client)
    return result
  }
  async function invoke(channel: string, arg: unknown, client: string) {
    if (!hasKey(handlers, channel)) throw new Error('Unknown channel: ' + channel)
    return dispatch(channel, arg, client)
  }
  function forward<K extends keyof Sends>(key: K, arg: unknown, client: string) {
    const parsed = sendParsers[key].safeParse(arg)
    if (parsed.success) senders[key](parsed.data, client)
  }
  function send(channel: string, arg: unknown, client: string) {
    if (hasKey(senders, channel)) forward(channel, arg, client)
  }
  ipcMain.on('chat:terminalResult', (e, raw: unknown) => {
    if (e.sender !== win.webContents) return
    const reply = terminalResult.safeParse(raw)
    if (reply.success) resolveTerminalRead(reply.data.id, reply.data.snapshot)
  })
  for (const channel of Object.keys(handlers)) {
    ipcMain.handle(channel, (e, arg) => {
      if (e.sender !== win.webContents) throw new Error('Invalid IPC sender')
      return invoke(channel, arg, DESKTOP)
    })
  }
  for (const channel of Object.keys(senders)) {
    ipcMain.on(channel, (e, arg) => {
      if (e.sender === win.webContents) send(channel, arg, DESKTOP)
    })
  }
  return {
    invoke,
    send,
    blocked: new Set(Object.keys(channels).filter((key) => hasKey(channels, key) && channels[key].local))
  }
}
