import { expect, it, vi } from 'vitest'
import { RemoteRequests } from './remoteRequests'

it('cancels outstanding calls and ignores late replies after reconnection', async () => {
  const calls = new RemoteRequests()
  const send = vi.fn()
  const before = calls.invoke('state:load', undefined, send)
  calls.cancel('offline')
  await expect(before).rejects.toThrow('offline')
  const after = calls.invoke('state:load', undefined, send)
  calls.receive({ t: 'result', id: send.mock.calls[0][0].id, ok: true, value: 'old' })
  calls.receive({ t: 'result', id: send.mock.calls[1][0].id, ok: true, value: 'new' })
  await expect(after).resolves.toBe('new')
})

it('rejects both failed writes and remote errors', async () => {
  const calls = new RemoteRequests()
  await expect(
    calls.invoke('read', null, () => {
      throw new Error('closed')
    })
  ).rejects.toThrow('closed')
  await expect(
    calls.invoke('read', null, (msg) => {
      calls.receive({ t: 'result', id: msg.id, ok: false, error: 'failed' })
    })
  ).rejects.toThrow('failed')
})
