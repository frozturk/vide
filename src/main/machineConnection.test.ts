import { beforeEach, expect, it, vi } from 'vitest'
import { encodePtyFrame } from '../shared/ptyFrame'
import { MachineConnection } from './machineConnection'

const server = vi.hoisted(() => ({ receive: vi.fn(async () => {}), close: vi.fn() }))
vi.mock('./web', () => ({ openRemoteClient: () => server }))

const summary = {
  projects: [{ id: 'p', name: 'Atlas' }],
  workspaces: [{ id: 'w', projectId: 'p', name: 'Main', workers: [{ scope: 'all', agentId: 'worker' }] }],
  agents: [{ id: 'a', workspaceId: 'w', title: 'Build', status: 'disconnected' as const }],
  pending: { all: 1 }
}
function peer(id: string) {
  const write = vi.fn()
  const changed = vi.fn()
  const event = vi.fn()
  const client = new MachineConnection({ id, name: id, session: id }, write, changed, event)
  return { client, write, event }
}
beforeEach(() => vi.clearAllMocks())

it('starts locked and never publishes local state or serves commands without a local grant', async () => {
  const { client, write } = peer('Studio')
  client.publish(summary)
  expect(write).not.toHaveBeenCalled()
  expect(client.machine.status).toBe('locked')
  await expect(client.invoke('state:load')).rejects.toThrow()
  client.receive({ t: 'overview', value: summary })
  client.receive({ t: 'invoke', ch: 'state:load', id: 1 })
  client.receive({ t: 'send', ch: 'pty:input' })
  expect(client.machine.status).toBe('online')
  expect(server.receive).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledWith({ t: 'result', id: 1, ok: false, error: 'Access denied' })
})

it('allows just the chosen peer, independently in each direction, and detaches immediately on revoke', () => {
  const a = peer('A'),
    b = peer('B')
  a.client.allow(true)
  const read = { t: 'invoke', ch: 'state:load', id: 1 }
  for (const { client } of [a, b]) {
    client.publish(summary)
    client.receive(read)
  }
  expect(a.write).toHaveBeenCalledWith({ t: 'overview', value: summary })
  expect(b.write).not.toHaveBeenCalledWith({ t: 'overview', value: summary })
  expect(server.receive).toHaveBeenCalledTimes(1)
  expect(a.client.machine.status).toBe('locked')
  a.client.allow(false)
  expect(server.close).toHaveBeenCalledOnce()
  expect(a.write).toHaveBeenLastCalledWith({ t: 'revoked' })
  a.client.receive(read)
  expect(server.receive).toHaveBeenCalledTimes(1)
})

it('isolates overlapping IDs, PTY data and results between two peers', async () => {
  const a = peer('A'),
    b = peer('B')
  for (const { client, write } of [a, b]) {
    client.receive({ t: 'overview', value: { ...summary, extra: '/private' } })
    expect(client.machine.overview).toEqual(summary)
    expect(write).not.toHaveBeenCalled()
  }
  const one = a.client.invoke('diff:get'),
    two = b.client.invoke('diff:get')
  b.client.receive({ t: 'result', id: 1, ok: true, value: 'b' })
  a.client.receive({ t: 'result', id: 1, ok: true, value: 'a' })
  expect(await Promise.all([one, two])).toEqual(['a', 'b'])
  b.client.receive(encodePtyFrame('a', Uint8Array.of(42)))
  expect(b.event).toHaveBeenCalledWith('pty:data', { agentId: 'a', data: Uint8Array.of(42) })
  b.client.receive({ t: 'event', ch: 'machines:selected', payload: { machine: 'local' } })
  b.client.receive({ t: 'event', ch: 'pty:state', payload: { agentId: 'a', state: 123, activity: null } })
  expect(b.event).toHaveBeenCalledTimes(1)
  b.client.receive({ t: 'event', ch: 'pty:state', payload: { agentId: 'a', state: 'idle', activity: null } })
  expect(b.event).toHaveBeenLastCalledWith('pty:state', { agentId: 'a', state: 'idle', activity: null })
  expect(a.event).not.toHaveBeenCalled()
})

it('clears state and drops pending work on remote revocation without changing local grants', async () => {
  const { client, write } = peer('A')
  client.allow(true)
  client.receive({ t: 'overview', value: summary })
  const pending = client.invoke('chat:send')
  client.receive({ t: 'revoked' })
  await expect(pending).rejects.toThrow('disconnected')
  expect(client.machine).toMatchObject({ status: 'locked', allowed: true })
  expect(client.machine.overview).toBeUndefined()
  client.send('pty:input', {})
  expect(write).toHaveBeenCalledOnce()
  client.close()
  client.receive({ t: 'overview', value: summary })
  expect(client.machine.overview).toBeUndefined()
})
