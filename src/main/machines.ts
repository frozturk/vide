import { ipcMain, shell, type BrowserWindow, type WebContents } from 'electron'
import { machineRoster, LOCAL } from './machineRoster'
import { channels, hasKey, parseInput, parseResult, sends } from '../shared/channels'
import type { MachineOverview } from '../shared/machines'
import { machineViews } from './machineViews'
import type { MachineConnection } from './machineConnection'
import { setRelayGroup } from './relay'

export function startMachines(win: BrowserWindow, localOverview: () => Promise<MachineOverview>) {
  const connections = new Map<string, MachineConnection>()
  const views = machineViews(win, connections)
  const { owner } = views
  const roster = machineRoster(connections, views, localOverview)
  setRelayGroup(roster.group)
  const guestConnection = (sender: WebContents) => {
    const id = owner(sender)
    const client = id && connections.get(id)
    if (!client) throw new Error('No remote machine')
    return client
  }
  ipcMain.handle('machines:list', (e) => {
    if (!owner(e.sender)) throw new Error('Unknown machine view')
    return roster.list()
  })
  ipcMain.handle('machines:pair', (e, route: unknown, action: unknown, code?: unknown) => {
    if (
      owner(e.sender) !== LOCAL ||
      typeof route !== 'string' ||
      (code !== undefined && typeof code !== 'string') ||
      (action !== 'confirm' && action !== 'reject' && action !== 'retry')
    )
      throw new Error('Pair devices on this computer')
    roster.pairDevice(route, action, code)
  })
  ipcMain.handle('machines:allow', (e, id: unknown, enabled: unknown) => {
    if (owner(e.sender) !== LOCAL || typeof id !== 'string' || typeof enabled !== 'boolean')
      throw new Error('Change access on this computer')
    roster.allow(id, enabled)
  })
  ipcMain.handle('machines:invoke', async (e, ch: unknown, arg: unknown) => {
    const client = guestConnection(e.sender)
    if (ch === 'open:external') {
      const { url } = parseInput(ch, arg)
      if (client.machine.id === views.active && /^https?:\/\//i.test(url)) return shell.openExternal(url)
      return
    }
    if (!hasKey(channels, ch) || channels[ch].local) throw new Error('Unavailable remote command')
    const result = await client.invoke(ch, parseInput(ch, arg))
    return parseResult(ch, result)
  })
  ipcMain.on('machines:send', (e, ch: unknown, arg: unknown) => {
    const id = owner(e.sender)
    // A guest requests sidebar metadata before it becomes visible and on
    // hidden reconnects. Input, resizing and view selection require focus.
    if (!id || !hasKey(sends, ch) || (ch !== 'pty:sync' && id !== views.active)) return
    const input = sends[ch].safeParse(arg)
    if (input.success) connections.get(id)?.send(ch, input.data)
  })
  const drafts = new Set<WebContents>()
  ipcMain.on('machines:drafts', (e, dirty: unknown) => {
    if (!owner(e.sender) || typeof dirty !== 'boolean') return
    if (dirty) drafts.add(e.sender)
    else drafts.delete(e.sender)
  })
  const timer = setInterval(() => void roster.refreshLocal(), 3000)
  win.once('closed', () => {
    setRelayGroup(undefined)
    clearInterval(timer)
    views.close()
    roster.close()
    drafts.clear()
  })
  return () => {
    for (const wc of drafts) if (wc.isDestroyed() || !owner(wc)) drafts.delete(wc)
    return drafts.size > 0
  }
}
