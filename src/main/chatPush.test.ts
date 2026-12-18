import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { sendNotification } from 'web-push'
import { ChatPush, PushDevices } from './chatPush'

vi.mock('web-push', async (original) => ({
  ...(await original<typeof import('web-push')>()),
  sendNotification: vi.fn()
}))
const input = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/test',
  keys: { auth: 'a'.repeat(22), p256dh: 'b'.repeat(87) }
}

it('keeps subscriptions private, bound to an approved viewer, and clears expired subscriptions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vide-push-'))
  const store = new PushDevices(join(dir, 'devices'))
  const id = 'viewer'
  store.allowed.add(id)
  const push = new ChatPush(join(dir, 'keys'), store)
  try {
    expect(push.info(id).enabled).toBe(false)
    expect(() => push.set(id, { ...input, endpoint: 'https://example.com/other' })).toThrow()
    push.set(id, input)
    expect(push.info(id).enabled).toBe(true)
    vi.mocked(sendNotification).mockRejectedValueOnce({ statusCode: 410 })
    await push.send('one', 'input')
    expect(sendNotification).toHaveBeenCalledWith(
      input,
      JSON.stringify({ scope: 'one', alert: 'input' }),
      expect.objectContaining({ urgency: 'high' })
    )
    expect(push.info(id).enabled).toBe(false)
    push.set(id, input)
    store.allowed.delete(id)
    await push.send('one', 'finished')
    expect(sendNotification).toHaveBeenCalledTimes(1)
    expect(() => push.set(id, input)).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
