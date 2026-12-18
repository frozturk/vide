import { useEffect, useState } from 'react'

export function ChatAlerts(): React.JSX.Element {
  const [info, setInfo] = useState<{ publicKey: string; enabled: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const supported =
    window.isSecureContext && 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator

  useEffect(() => {
    if (!supported) return
    window.vide
      .chatPushInfo()
      .then(setInfo)
      .catch(() => setError('Alerts unavailable on this host.'))
  }, [supported])

  async function toggle(): Promise<void> {
    if (!info || busy) return
    setBusy(true)
    setError('')
    try {
      if (!info.enabled && (await Notification.requestPermission()) !== 'granted')
        throw new Error('Allow notifications in your browser settings first.')
      const registration = await navigator.serviceWorker.getRegistration()
      if (!registration?.active) throw new Error('Reload Vide to activate notifications.')
      const manager = registration.pushManager
      const previous = await manager.getSubscription()
      if (info.enabled) {
        await window.vide.chatPushSet(null)
        setInfo({ ...info, enabled: false })
        await previous?.unsubscribe()
      } else {
        const key = Uint8Array.from(atob(info.publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
        const oldKey = previous?.options.applicationServerKey
        if (previous && (!oldKey || new Uint8Array(oldKey).toString() !== key.toString())) await previous.unsubscribe()
        const sub = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
        await window.vide.chatPushSet(sub.toJSON())
        setInfo({ ...info, enabled: true })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 border-t border-zinc-800 pt-2">
      {supported ? (
        <label className="flex items-center gap-2 py-1">
          <input type="checkbox" checked={!!info?.enabled} disabled={!info || busy} onChange={() => void toggle()} />
          Notify this device about questions and task results
        </label>
      ) : (
        <p className="text-xs text-zinc-400">
          For alerts, open Vide over HTTPS in a supported browser. On iPhone, add Vide to your Home Screen first.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-amber-400">
          {error}
        </p>
      )}
    </div>
  )
}
