import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { sendNotification } from 'web-push'
import { ChatPush } from './chatPush'
import { PairingStore } from './pairing'

vi.mock('web-push', async (original) => ({ ...await original<typeof import('web-push')>(), sendNotification: vi.fn() }))
const input = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { auth: 'a'.repeat(22), p256dh: 'b'.repeat(87) } }

it('keeps subscriptions private, bound to a paired device, and clears expired subscriptions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vide-push-'))
  const store = new PairingStore([], () => {})
  const id = store.authenticate(store.pair(store.currentCode().code, 'Safari')!)!
  const push = new ChatPush(join(dir, 'keys'), store)
  try {
    expect(push.info(id).enabled).toBe(false)
    expect(() => push.set(id, { ...input, endpoint: 'https://example.com/other' })).toThrow()
    push.set(id, input)
    expect(store.list()[0]).not.toHaveProperty('alerts')
    expect(push.info(id).enabled).toBe(true)
    vi.mocked(sendNotification).mockRejectedValueOnce({ statusCode: 410 })
    await push.send('one', 'input')
    expect(sendNotification).toHaveBeenCalledWith(input, JSON.stringify({ scope: 'one', alert: 'input' }), expect.objectContaining({ urgency: 'high' }))
    expect(push.info(id).enabled).toBe(false)
    push.set(id, input)
    store.revoke(id)
    await push.send('one', 'finished')
    expect(sendNotification).toHaveBeenCalledTimes(1)
    expect(() => push.set(id, input)).toThrow()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
