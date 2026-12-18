import { app, ipcMain, shell, type BrowserWindow, type WebContents } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Machine, MachineOverview } from '../shared/machines'
import { machineViews } from './machineViews'
import { MachineConnection } from './machineConnection'
import { setRelayGroup, type PairAction } from './relay'
import { runtimeStateFile } from './runtime'

const LOCAL = 'local'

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
  const views = machineViews(win, connections)
  const { owner, dispose } = views
  const local: Machine = { id: LOCAL, name: 'This computer', status: 'online' }
  let stopped = false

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
  const publish = () => views.publish(list())
  const refreshLocal = async () => {
    if (!connections.size || stopped) return
    const data = await localOverview().catch(() => undefined)
    if (!data || stopped) return
    if (JSON.stringify(data) === JSON.stringify(local.overview)) return
    local.overview = data
    for (const client of connections.values()) client.publish(data)
    publish()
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
          views.send(peer.id, ch, payload)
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
  ipcMain.handle('machines:invoke', (e, ch: string, arg) => {
    const client = guestConnection(e.sender)
    if (ch === 'open:external') {
      if (client.machine.id === views.active && /^https?:\/\//i.test(arg.url)) return shell.openExternal(arg.url)
      return
    }
    return client.invoke(ch, arg)
  })
  ipcMain.on('machines:send', (e, ch: string, arg) => {
    const id = owner(e.sender)
    if (id === views.active) connections.get(id)?.send(ch, arg)
  })
  void refreshLocal()
  const timer = setInterval(() => void refreshLocal(), 3000)
  win.once('closed', () => {
    stopped = true
    setRelayGroup(undefined)
    clearInterval(timer)
    views.close()
    for (const client of connections.values()) client.close()
  })
}
