import { z } from 'zod'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { generateVAPIDKeys, sendNotification, type PushSubscription, type VapidKeys } from 'web-push'
import type { ChatUpdate } from '../shared/chat'

const vapid = z.object({ publicKey: z.string(), privateKey: z.string() })
const pushSubscription = z.object({ endpoint: z.string(), keys: z.object({ auth: z.string(), p256dh: z.string() }) })
const records = z.record(z.string(), z.object({ publicKey: z.string(), subscription: pushSubscription }))
type Alerts = { publicKey: string; subscription: PushSubscription }

export class PushDevices {
  allowed = new Set<string>()
  private records: Record<string, Alerts> = {}
  constructor(private file: string) {
    try {
      this.records = records.parse(JSON.parse(readFileSync(file, 'utf8')))
    } catch {}
  }

  subscriptions(publicKey: string) {
    return Object.entries(this.records).flatMap(([id, value]) =>
      this.allowed.has(id) && value.publicKey === publicKey ? [{ id, subscription: value.subscription }] : []
    )
  }

  setAlerts(id: string, value?: Alerts) {
    if (!this.allowed.has(id)) throw new Error('Device unavailable')
    if (value) this.records[id] = value
    else delete this.records[id]
    writeFileSync(this.file, JSON.stringify(this.records), { mode: 0o600 })
  }
}

function subscription(input: unknown): PushSubscription {
  const parsed = pushSubscription.safeParse(input)
  if (!parsed.success) throw new Error('Unsupported push subscription')
  const { endpoint, keys } = parsed.data
  if (
    endpoint.length > 4096 ||
    !/^https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[\w-]+\.)*push\.apple\.com|(?:[\w-]+\.)*notify\.windows\.com)\/[^\s#]+$/.test(
      endpoint
    ) ||
    !/^[\w-]{22}$/.test(keys.auth) ||
    !/^[\w-]{87}$/.test(keys.p256dh)
  ) {
    throw new Error('Unsupported push subscription')
  }
  return { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } }
}

export class ChatPush {
  private keys?: VapidKeys

  constructor(
    private file: string,
    private devices: PushDevices
  ) {}

  private loadKeys(): VapidKeys {
    if (!this.keys) {
      if (existsSync(this.file)) this.keys = vapid.parse(JSON.parse(readFileSync(this.file, 'utf8')))
      else {
        const keys = generateVAPIDKeys()
        writeFileSync(this.file, JSON.stringify(keys), { flag: 'wx', mode: 0o600 })
        this.keys = keys
      }
    }
    return this.keys
  }

  info(id: string) {
    const { publicKey } = this.loadKeys()
    return { publicKey, enabled: this.devices.subscriptions(publicKey).some((d) => d.id === id) }
  }

  set(id: string, input: unknown): void {
    this.devices.setAlerts(
      id,
      input === null ? undefined : { publicKey: this.loadKeys().publicKey, subscription: subscription(input) }
    )
  }

  async send(scope: string, alert: NonNullable<ChatUpdate['alert']>): Promise<void> {
    if (!this.keys && !existsSync(this.file)) return
    const keys = this.loadKeys()
    const targets = this.devices.subscriptions(keys.publicKey)
    await Promise.all(
      targets.map(async ({ id, subscription: target }) => {
        try {
          await sendNotification(subscription(target), JSON.stringify({ scope, alert }), {
            TTL: 1200,
            timeout: 10000,
            urgency: alert === 'input' ? 'high' : 'normal',
            vapidDetails: { ...keys, subject: 'https://github.com/frozturk/vide' }
          })
        } catch (e) {
          const status =
            e && typeof e === 'object' && 'statusCode' in e && typeof e.statusCode === 'number'
              ? e.statusCode
              : undefined
          if (
            (status === 404 || status === 410) &&
            this.devices.subscriptions(keys.publicKey).some((d) => d.id === id && d.subscription === target)
          ) {
            this.devices.setAlerts(id)
          } else console.warn('[vide/push] Delivery failed', status ?? 'offline')
        }
      })
    )
  }
}
