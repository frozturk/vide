import { existsSync, readFileSync, writeFileSync } from 'fs'
import { generateVAPIDKeys, sendNotification, type PushSubscription, type VapidKeys } from 'web-push'
import type { ChatUpdate } from '../shared/chat'
import type { PairingStore } from './pairing'

function subscription(input: unknown): PushSubscription {
  const { endpoint, keys } = (input ?? {}) as Partial<PushSubscription>
  if (typeof endpoint !== 'string' || endpoint.length > 4096 ||
      !/^https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[\w-]+\.)*push\.apple\.com|(?:[\w-]+\.)*notify\.windows\.com)\/[^\s#]+$/.test(endpoint) ||
      typeof keys?.auth !== 'string' || !/^[\w-]{22}$/.test(keys.auth) ||
      typeof keys.p256dh !== 'string' || !/^[\w-]{87}$/.test(keys.p256dh)) {
    throw new Error('Unsupported push subscription')
  }
  return { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } }
}

export class ChatPush {
  private keys?: VapidKeys

  constructor(private file: string, private devices: PairingStore) {}

  private loadKeys(): VapidKeys {
    if (!this.keys) {
      if (existsSync(this.file)) this.keys = JSON.parse(readFileSync(this.file, 'utf8')) as VapidKeys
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
    this.devices.setAlerts(id, input === null ? undefined : { publicKey: this.loadKeys().publicKey, subscription: subscription(input) })
  }

  async send(scope: string, alert: NonNullable<ChatUpdate['alert']>): Promise<void> {
    if (!this.keys && !existsSync(this.file)) return
    const keys = this.loadKeys()
    const targets = this.devices.subscriptions(keys.publicKey)
    await Promise.all(targets.map(async ({ id, subscription: target }) => {
      try {
        await sendNotification(subscription(target), JSON.stringify({ scope, alert }), {
          TTL: 1200, timeout: 10000, urgency: alert === 'input' ? 'high' : 'normal',
          vapidDetails: { ...keys, subject: 'https://github.com/frozturk/vide' }
        })
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        if ((status === 404 || status === 410) && this.devices.subscriptions(keys.publicKey).some((d) => d.id === id && d.subscription === target)) {
          this.devices.setAlerts(id)
        } else console.warn('[vide/push] Delivery failed', status ?? 'offline')
      }
    }))
  }
}
