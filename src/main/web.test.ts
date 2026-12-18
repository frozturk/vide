import { expect, it, vi } from 'vitest'
import { configureRemote, openRemoteClient } from './web'
import { post } from './clients'
import { decodePtyFrame } from '../shared/ptyFrame'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('./pty', () => ({ detachClient: vi.fn() }))
vi.mock('./lifecycle', () => ({ cancelScripts: vi.fn() }))

it('routes viewer traffic, rejects local-only requests, and stops sending after close', async () => {
  const invoke = vi.fn(async (_ch, _arg, id) => {
    post(id, 'pty:data', { agentId: 'a', data: 'test' })
    post(id, 'state:changed', null)
    return 'ok'
  })
  const send = vi.fn()
  configureRemote({ invoke, send, blocked: new Set(['web:enroll']) })
  const write = vi.fn()
  const client = openRemoteClient(write, 'phone')
  await client.receive({ t: 'invoke', id: 1, ch: 'web:enroll' })
  expect(invoke).not.toHaveBeenCalled()
  expect(write.mock.calls[0][0]).toMatchObject({ ok: false })
  await client.receive({ t: 'invoke', id: 2, ch: 'terminal:attach' })
  const frame = decodePtyFrame(write.mock.calls[1][0])
  expect(Buffer.from(frame!.data).toString()).toBe('test')
  expect(write.mock.calls[3][0]).toMatchObject({ t: 'result', id: 2, value: 'ok' })
  await client.receive({ t: 'send', ch: 'pty:view', arg: { agentId: 'a' } })
  expect(send).toHaveBeenCalledOnce()
  client.close()
  post(invoke.mock.calls[0][2], 'state:changed', null)
  await client.receive({ t: 'send', ch: 'pty:input' })
  expect(write).toHaveBeenCalledTimes(4)
  expect(send).toHaveBeenCalledOnce()
})
