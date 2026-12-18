import { app, dialog, ipcMain, shell, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Destination, Machine, MachineOverview } from '../shared/machines'
import { MachineConnection } from './machineConnection'
import { setRelayGroup, type PairAction } from './relay'
import { runtimeStateFile } from './runtime'

interface Guest { view: WebContentsView; wc: WebContents; ready: boolean }
const LOCAL = 'local'

// A view runs Vide's own bundled renderer with one fixed IPC destination.
// No remote page, script or relay asset is ever loaded into a desktop view.
export function startMachines(win: BrowserWindow, localOverview: () => Promise<MachineOverview>): void {
  const connections = new Map<string, MachineConnection>()
  const file = join(app.getPath('userData'), runtimeStateFile('desktop-access'))
  type Grant = Pick<Machine, 'name' | 'role'>
  let grants = new Map<string, Grant>()
  let scope = ''
  const saveGrants = (updated: Map<string, Grant>) => {
    const entries = Array.from(updated, ([id, grant]) => ({ id, ...grant }))
    writeFileSync(file + '.tmp', JSON.stringify({ scope, grants: entries }), { mode: 0o600 })
    renameSync(file + '.tmp', file)
    grants = updated
  }
  let pair: ((route: string, action: PairAction, code?: string) => void) | undefined
  let permit: ((ids: string[]) => void) | undefined
  const guests = new Map<string, Guest>()
  const local: Machine = { id: LOCAL, name: 'This computer', status: 'online' }
  let active = LOCAL
  let next: Destination | undefined
  let stopped = false

  const owner = (sender: WebContents): string | undefined => {
    if (sender === win.webContents) return LOCAL
    for (const [id, guest] of guests) if (guest.wc === sender) return id
  }
  const guestConnection = (sender: WebContents) => {
    const id = owner(sender)
    const client = id && connections.get(id)
    if (!client) throw new Error('No remote machine')
    return client
  }
  const list = (): Machine[] => [
    local, ...Array.from(connections.values(), (client) => client.machine),
    ...Array.from(grants, ([id, grant]) => ({ id, ...grant, status: 'offline' as const, allowed: true }))
      .filter((m) => !connections.has(m.id))
  ]
  const publish = () => {
    if (stopped || win.isDestroyed()) return
    const items = list()
    win.webContents.send('machines:changed', items)
    for (const guest of guests.values()) {
      if (!guest.wc.isDestroyed()) guest.wc.send('machines:changed', items)
    }
  }
  const refreshLocal = async () => {
    if (!connections.size || stopped) return
    const data = await localOverview().catch(() => undefined)
    if (!data || stopped) return
    if (JSON.stringify(data) === JSON.stringify(local.overview)) return
    local.overview = data
    for (const client of connections.values()) client.publish(data)
    publish()
  }
  const bounds = () => {
    const [width, height] = win.getContentSize()
    return { x: 0, y: 0, width, height }
  }
  const activate = (target: Destination) => {
    const id = target.machine
    const guest = guests.get(id)
    if (id !== LOCAL && !guest?.ready) return
    next = undefined
    if (active !== id) {
      connections.get(active)?.send('pty:view', { agentId: null })
      const previous = guests.get(active)
      active = id
      if (previous) win.contentView.removeChildView(previous.view)
      if (guest) {
        win.contentView.addChildView(guest.view)
        guest.view.setBounds(bounds())
      }
    }
    const wc = guest?.wc ?? win.webContents
    win.webContents.send('machines:selected', target)
    for (const other of guests.values()) {
      if (other.ready && !other.wc.isDestroyed()) other.wc.send('machines:selected', target)
    }
    wc.focus()
  }
  const dispose = (id: string) => {
    if (next?.machine === id) next = undefined
    if (id === active && !stopped && !win.isDestroyed()) activate({ machine: LOCAL })
    const guest = guests.get(id)
    guests.delete(id)
    if (guest && !guest.wc.isDestroyed()) guest.wc.close()
  }
  setRelayGroup({
    scope(key, action) {
      pair = action
      scope = key
      grants.clear()
      delete local.overview
      if (scope) {
        try {
          const saved = JSON.parse(readFileSync(file, 'utf8'))
          if (saved.scope === scope && Array.isArray(saved.grants)) {
            for (const grant of saved.grants) {
              if (typeof grant?.id === 'string' && typeof grant.name === 'string') {
                grants.set(grant.id, { name: grant.name, role: grant.role })
              }
            }
          }
        } catch { /* Missing or unreadable grants default to no access. */ }
      }
      publish()
    },
    roster(peers, write, updateAccess) {
      if (stopped) return
      permit = updateAccess
      const sessions = new Map(peers.map((peer) => [peer.id, peer.session]))
      // Only a live roster includes all members, including offline devices.
      if (permit) {
        const previous = grants.size
        for (const id of grants.keys()) if (!sessions.has(id)) grants.delete(id)
        if (previous !== grants.size) {
          try { saveGrants(grants) } catch { console.warn('Could not persist removed devices') }
        }
        permit([...grants.keys()])
      }
      for (const [id, client] of connections) {
        if (sessions.get(id) === client.peer.session) continue
        client.close()
        connections.delete(id)
        dispose(id)
      }
      for (const peer of peers) {
        if (connections.has(peer.id)) continue
        const client = new MachineConnection(peer, (body) => write(peer.session, body), () => {
          if (client.machine.status === 'locked') dispose(peer.id)
          publish()
        }, (ch, payload) => {
          const wc = guests.get(peer.id)?.wc
          if (wc && !wc.isDestroyed()) wc.send(ch, payload)
        })
        connections.set(peer.id, client)
        client.allow(grants.has(peer.id))
        if (local.overview) client.publish(local.overview)
      }
      publish()
      void refreshLocal()
    },
    link(id, route, state) {
      const client = connections.get(id)
      if (!client || (client.peer.role !== 'viewer' && client.peer.session !== route)) return
      const links = client.machine.links ??= {}
      if (state) links[route] = state
      else delete links[route]
      if (client.peer.role !== 'viewer') {
        if (state?.status === 'direct') {
          if (client.machine.status === 'offline') client.machine.status = 'locked'
          if (local.overview) client.publish(local.overview)
        } else if (state?.status !== 'reconnecting') {
          client.disconnected()
          if (!state || state.status === 'changed' || state.status === 'rejected') dispose(id)
        }
      }
      publish()
    },
    receive(session, body) {
      for (const client of connections.values()) {
        if (session && client.peer.session === session) return client.receive(body)
      }
    }
  })
  const select = async (target: Destination) => {
    const id = target.machine
    if (id !== LOCAL && connections.get(id)?.machine.status !== 'online') throw new Error('Machine offline')
    if (id === LOCAL || guests.get(id)?.ready) return activate(target)
    next = target
    if (guests.has(id)) return
    const view = new WebContentsView({ webPreferences: {
      preload: join(__dirname, '../preload/index.js'), additionalArguments: ['--vide-machine=' + id],
      partition: 'vide-client-' + id, sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false
    } })
    // The view drops its webContents property before the destroyed event.
    const wc = view.webContents
    guests.set(id, { view, wc, ready: false })
    view.setBounds(bounds())
    wc.on('will-navigate', (event) => event.preventDefault())
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    wc.on('render-process-gone', () => dispose(id))
    wc.once('destroyed', () => { if (guests.get(id)?.view === view) dispose(id) })
    try {
      if (process.env.ELECTRON_RENDERER_URL) await wc.loadURL(process.env.ELECTRON_RENDERER_URL)
      else await wc.loadFile(join(__dirname, '../renderer/index.html'))
    } catch { dispose(id); throw new Error('Could not open the machine view') }
  }

  ipcMain.handle('machines:list', (e) => {
    if (!owner(e.sender)) throw new Error('Unknown machine view')
    return list()
  })
  ipcMain.handle('machines:pair', (e, route: string, action: PairAction, code?: string) => {
    if (owner(e.sender) !== LOCAL || !pair || !scope) throw new Error('Pair devices on this computer')
    pair(route, action, code)
  })
  ipcMain.handle('machines:allow', (e, id: string, enabled: boolean) => {
    if (owner(e.sender) !== LOCAL || !scope || typeof enabled !== 'boolean') throw new Error('Change access on this computer')
    const client = connections.get(id)
    if (enabled && !client) throw new Error('This computer is offline')
    const updated = new Map(grants)
    if (enabled && client) updated.set(id, { name: client.machine.name, role: client.machine.role })
    else updated.delete(id)
    saveGrants(updated)
    permit?.([...grants.keys()])
    client?.allow(enabled)
    if (enabled && local.overview) client?.publish(local.overview)
    publish()
    void refreshLocal()
  })
  ipcMain.handle('machines:select', (e, target: Destination) => {
    const id = owner(e.sender)
    if (!id) throw new Error('Unknown machine view')
    // A second click or key release may already be queued when views switch.
    if (id !== active) return
    return select(target)
  })
  ipcMain.on('machines:ready', (e) => {
    const id = owner(e.sender)
    if (!id) return
    const guest = guests.get(id)
    if (guest) guest.ready = true
    if (next?.machine === id) activate(next)
    else if (guest && active === id && !next) activate({ machine: id })
  })
  ipcMain.on('machines:failed', (e) => {
    const id = owner(e.sender)
    if (!id || id === LOCAL) return
    if (next?.machine === id) void dialog.showMessageBox(win, {
      type: 'error', message: 'Could not open the remote machine.',
      detail: 'Check the connection and Vide version on the other computer, then try again.'
    })
    dispose(id)
  })
  ipcMain.handle('machines:invoke', (e, ch: string, arg) => {
    const client = guestConnection(e.sender)
    if (ch === 'open:external') {
      if (client.machine.id === active && /^https?:\/\//i.test(arg.url)) return shell.openExternal(arg.url)
      return
    }
    return client.invoke(ch, arg)
  })
  ipcMain.on('machines:send', (e, ch: string, arg) => {
    const id = owner(e.sender)
    if (id === active) connections.get(id)?.send(ch, arg)
  })
  // Electron can restore keyboard focus to the underlying page on window activation.
  win.webContents.on('focus', () => {
    const guest = guests.get(active)
    if (guest && !guest.wc.isDestroyed()) guest.wc.focus()
  })
  win.on('resize', () => guests.get(active)?.view.setBounds(bounds()))
  void refreshLocal()
  const timer = setInterval(() => void refreshLocal(), 3000)
  win.once('closed', () => {
    stopped = true
    setRelayGroup(undefined)
    clearInterval(timer)
    for (const id of guests.keys()) dispose(id)
    for (const client of connections.values()) client.close()
  })
}
