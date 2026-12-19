import type { Machine, MachineOverview } from '../shared/machines'
import { machineAccess } from './machineAccess'
import type { machineViews } from './machineViews'
import { MachineConnection } from './machineConnection'
import type { PairAction, RelayGroup } from './relay'

export const LOCAL = 'local'

export function machineRoster(
  connections: Map<string, MachineConnection>,
  views: ReturnType<typeof machineViews>,
  localOverview: () => Promise<MachineOverview>
) {
  const access = machineAccess()
  let pair: ((route: string, action: PairAction, code?: string) => void) | undefined
  let permit: ((ids: string[]) => void) | undefined
  const { dispose } = views
  const local: Machine = { id: LOCAL, name: 'This computer', status: 'online' }
  let stopped = false

  const list = (): Machine[] => [
    local,
    ...Array.from(connections.values(), (client) => client.machine),
    ...Array.from(access.grants, ([id, grant]) => ({ id, ...grant, status: 'offline' as const, allowed: true })).filter(
      (m) => !connections.has(m.id)
    )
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
  const group: RelayGroup = {
    scope(key, action) {
      views.retain(new Set())
      pair = action
      delete local.overview
      access.load(key)
      publish()
    },
    roster(peers, write, updateAccess) {
      if (stopped) return
      permit = updateAccess
      const members = new Map(peers.map((peer) => [peer.id, peer]))
      // Only a live roster includes all members, including offline devices.
      if (permit) {
        const ids = new Set(members.keys())
        access.retain(ids)
        views.retain(ids)
        permit([...access.grants.keys()])
      }
      // Requests belong to a session. The renderer and its unsent drafts
      // belong to the device and survive a temporary loss of signaling.
      for (const [id, client] of connections) {
        const peer = members.get(id)
        if (peer && peer.session === client.peer.session) {
          // A new host session starts with empty grants until it publishes access.
          if (client.peer.invited && !peer.invited) client.revoked()
          client.peer = peer
          continue
        }
        client.close()
        connections.delete(id)
      }
      for (const peer of peers) {
        if (connections.has(peer.id)) continue
        const client = new MachineConnection(
          peer,
          (body) => write(peer.session, body),
          () => {
            if (client.machine.status === 'locked') dispose(peer.id)
            publish()
          },
          (ch, payload) => {
            views.send(peer.id, ch, payload)
          }
        )
        connections.set(peer.id, client)
        client.allow(access.grants.has(peer.id))
        if (local.overview) client.publish(local.overview)
      }
      publish()
      void refreshLocal()
    },
    link(id, route, state) {
      const client = connections.get(id)
      if (!client || (client.peer.role !== 'viewer' && client.peer.session !== route)) return
      const links = (client.machine.links ??= {})
      if (state) links[route] = state
      else delete links[route]
      if (client.peer.role !== 'viewer') {
        if (state?.status === 'direct') {
          if (client.machine.status === 'offline') client.machine.status = 'locked'
          if (local.overview) client.publish(local.overview)
        } else if (state?.status !== 'reconnecting') {
          client.disconnected()
          if (state?.status === 'changed' || state?.status === 'rejected') dispose(id)
        }
      }
      publish()
    },
    receive(session, body) {
      for (const client of connections.values()) {
        if (session && client.peer.session === session) return client.receive(body)
      }
    }
  }

  function pairDevice(route: string, action: PairAction, code?: string) {
    if (!pair || !access.active) throw new Error('Pair devices on this computer')
    pair(route, action, code)
  }
  function allow(id: string, enabled: boolean) {
    if (!access.active) throw new Error('Change access on this computer')
    const client = connections.get(id)
    if (enabled && !client) throw new Error('This computer is offline')
    access.allow(id, enabled ? client?.machine : undefined)
    permit?.([...access.grants.keys()])
    client?.allow(enabled)
    if (enabled && local.overview) client?.publish(local.overview)
    publish()
    void refreshLocal()
  }
  function close() {
    stopped = true
    for (const client of connections.values()) client.close()
    connections.clear()
  }
  return { group, refreshLocal, list, pairDevice, allow, close }
}
