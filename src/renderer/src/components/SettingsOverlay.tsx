import { defaultProviders } from '../../../shared/providers'
import { config as schema } from '../../../shared/contracts'
import { closeDialog } from '../actions'
import { runtime } from '../runtime'
import { useEffect, useRef, useState } from 'react'
import { PairDevice } from './PairDevice'
import { useStore } from '../store'
import type { AgentKind, Config, WebInfo } from '../../../shared/types'

export function SettingsOverlay(): React.JSX.Element | null {
  const open = useStore((s) => s.dialog?.kind === 'settings')
  if (!open) return null
  return <SettingsInner />
}

function SettingsInner(): React.JSX.Element {
  const config = useStore((s) => s.config)
  const remoteName = useStore((s) => s.machines.find((m) => m.id !== 'local' && m.id === runtime.machine)?.name)
  const [draft, setDraft] = useState<Config | null>(config)
  const baseline = useRef(config)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [saved, setSaved] = useState(false)

  const close = closeDialog

  async function save(): Promise<void> {
    if (!draft || !baseline.current || busy) return
    const result = schema.safeParse(draft)
    if (!result.success) {
      setFailure(result.error.issues[0].message)
      return
    }
    setBusy(true)
    setFailure('')
    try {
      const updated = await window.vide.configSave(result.data, baseline.current)
      baseline.current = updated
      useStore.setState({ config: updated })
      setDraft(updated)
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    } catch (error) {
      setFailure(String(error))
    } finally {
      setBusy(false)
    }
  }

  function setField<K extends keyof Config>(key: K, value: Config[K]): void {
    if (!draft) return
    setSaved(false)
    setDraft({ ...draft, [key]: value })
  }

  if (!draft) return <></>

  return (
    <div
      className="sheet-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onMouseDown={close}
    >
      <div
        className="sheet-panel flex max-h-[80vh] w-[640px] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        style={{ marginTop: 'var(--toolbar-h)' }}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-6 py-4">
          <span className="truncate text-base font-semibold text-zinc-100">
            Settings{remoteName && ' · ' + remoteName}
          </span>
          <button
            onClick={close}
            className="rounded-lg px-2 py-1 text-sm text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-300"
          >
            <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor">
              <path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.75.75 0 1 1 1.06 1.06L9.06 8l3.22 3.22a.75.75 0 1 1-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 0 1-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z" />
            </svg>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <fieldset disabled={busy} className="min-w-0">
            <div className="mb-6">
              <div className="mb-3 text-xs font-medium uppercase tracking-wider text-zinc-500">General</div>
              <div className="flex flex-col gap-4">
                <Field label="Shell" hint="Path to shell binary. Leave empty for the default shell">
                  <input
                    type="text"
                    value={draft.shell ?? ''}
                    onChange={(e) => setField('shell', e.target.value || undefined)}
                    placeholder={/win/i.test(navigator.platform) ? 'powershell.exe' : '/bin/zsh'}
                    className={inputCls}
                  />
                </Field>
              </div>
            </div>

            {runtime.canManageDevices && <RemoteAccess />}

            <AgentProviders kinds={draft.agentKinds} change={(kinds) => setField('agentKinds', kinds)} />
          </fieldset>
        </div>

        <div className="flex items-center justify-between border-t border-zinc-800 px-6 py-4">
          <span className="text-xs text-zinc-600">
            {failure ? (
              <span role="alert" className="text-red-400">
                {failure}
              </span>
            ) : saved ? (
              <span className="text-emerald-400">Saved!</span>
            ) : (
              'Changes apply to new agents'
            )}
          </span>
          <div className="flex gap-2">
            <button
              onClick={close}
              className="rounded-lg px-4 py-2 text-sm text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
            >
              Cancel
            </button>
            <button
              onClick={() => void save()}
              disabled={busy}
              className="rounded-lg bg-zinc-100 px-5 py-2 text-sm font-semibold text-zinc-900 transition hover:bg-white disabled:opacity-40"
            >
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function AgentProviders({ kinds, change }: { kinds: AgentKind[]; change(kinds: AgentKind[]): void }) {
  const [keys, setKeys] = useState(() => kinds.map(() => crypto.randomUUID()))
  function restore() {
    const defaults = defaultProviders()
    setKeys(defaults.map(() => crypto.randomUUID()))
    change(defaults)
  }

  function updateKind(index: number, patch: Partial<AgentKind>) {
    change(kinds.map((kind, i) => (i === index ? { ...kind, ...patch } : kind)))
  }

  function addKind() {
    setKeys([...keys, crypto.randomUUID()])
    change([...kinds, { id: 'custom-' + Date.now(), name: 'New Agent', command: '', color: '#8b8b8b' }])
  }

  function removeKind(index: number) {
    setKeys(keys.filter((_, i) => i !== index))
    change(kinds.filter((_, i) => i !== index))
  }

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">Agent Providers</span>
        <button className="ml-auto mr-3 text-xs text-zinc-400 hover:text-white" onClick={restore}>
          Restore Defaults
        </button>
        <button
          onClick={addKind}
          className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
        >
          + Add Provider
        </button>
      </div>
      <div className="flex flex-col gap-3">
        {!kinds.length && (
          <p className="text-sm text-zinc-400">Add a provider or restore defaults to launch terminals.</p>
        )}
        {kinds.map((k, i) => (
          <div key={keys[i]} className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-4">
            <div className="mb-3 flex items-center gap-2">
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                style={{ background: `${k.color}22`, color: k.color }}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                  <circle cx="8" cy="8" r="6" opacity="0.3" />
                  <circle cx="8" cy="8" r="3" />
                </svg>
              </span>
              <input
                type="color"
                value={k.color}
                onChange={(e) => updateKind(i, { color: e.target.value })}
                className="h-7 w-7 cursor-pointer rounded border border-zinc-700 bg-transparent"
              />
              <input
                type="text"
                value={k.name}
                onChange={(e) => updateKind(i, { name: e.target.value })}
                placeholder="Name"
                className={`${inputCls} flex-1`}
              />
              <button
                onClick={() => removeKind(i)}
                className="rounded-lg p-1.5 text-zinc-600 transition hover:bg-red-950/50 hover:text-red-400"
              >
                <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M11 1.75V3h2.25a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1 0-1.5H5V1.75C5 .784 5.784 0 6.75 0h2.5C10.216 0 11 .784 11 1.75zM4.496 6.675l.66 6.6a.25.25 0 0 0 .249.225h5.19a.25.25 0 0 0 .249-.225l.66-6.6a.75.75 0 0 1 1.492.149l-.66 6.6A1.748 1.748 0 0 1 10.595 15h-5.19a1.75 1.75 0 0 1-1.741-1.575l-.66-6.6a.75.75 0 0 1 1.492-.15z" />
                </svg>
              </button>
            </div>
            <div className="flex flex-col gap-3">
              <Field label="ID" hint="Unique identifier (e.g. claude, codex)">
                <input
                  type="text"
                  value={k.id}
                  onChange={(e) => updateKind(i, { id: e.target.value })}
                  className={inputCls}
                />
              </Field>
              <Field
                label="Command"
                hint="Leave empty to open a shell. Chat tasks require the built-in Claude or Codex command."
              >
                <input
                  type="text"
                  value={k.command}
                  onChange={(e) => updateKind(i, { command: e.target.value })}
                  placeholder="e.g. claude"
                  className={inputCls}
                />
              </Field>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function RemoteAccess(): React.JSX.Element {
  const machines = useStore((s) => s.machines)
  const [url, setUrl] = useState(useStore.getState().config?.relayUrl ?? '')
  const [info, setInfo] = useState<WebInfo>({ state: 'loading' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let cancelled = false
    const load = () =>
      window.vide
        .webInfo()
        .then((next) => {
          if (!cancelled) setInfo(next)
        })
        .catch(() => {})
    void load()
    const timer = setInterval(load, 1500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  async function run(task: () => Promise<WebInfo>) {
    setBusy(true)
    setError('')
    try {
      setInfo(await task())
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : 'Could not reach the relay.')
    } finally {
      setBusy(false)
    }
  }

  const pending = info.state === 'pending'
  const online = info.state === 'online'
  const action = 'rounded-lg bg-zinc-100 px-3 py-2 text-sm font-medium text-zinc-950 disabled:opacity-40'
  return (
    <section className="mb-6">
      <h3 className="mb-3 text-xs font-medium uppercase tracking-wider text-zinc-500">Remote access</h3>
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-4">
        {info.state === 'loading' ? (
          <p className="text-sm">Loading…</p>
        ) : !info.id ? (
          <>
            <p className="mb-3 text-xs leading-relaxed text-zinc-400">
              Enter your Vide relay URL. Finish enrollment in your default browser. Access starts off for every device.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="url"
                aria-label="Relay URL"
                className={inputCls}
                placeholder="https://vide.example.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <button
                className={action}
                disabled={busy || !url.trim()}
                onClick={() => void run(() => window.vide.webEnroll(url.trim()))}
              >
                Enroll
              </button>
            </div>
          </>
        ) : pending ? (
          <>
            <p className="text-sm text-zinc-300">Enter this code on {info.base} within five minutes.</p>
            <div className="my-3 select-all font-mono text-2xl tracking-widest">{info.code}</div>
            <div className="flex items-center justify-between text-xs">
              <button
                className="text-sky-400"
                onClick={() => void window.vide.openExternal(info.base + '/activate#' + info.id)}
              >
                Reopen browser
              </button>
              <button disabled={busy} onClick={() => void run(() => window.vide.webLeave())}>
                Cancel enrollment
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate">{info.base}</span>
              <span className={online ? 'text-emerald-400' : 'text-amber-400'}>
                {online
                  ? 'Connected'
                  : info.state === 'revoked'
                    ? 'Revoked'
                    : info.error
                      ? 'Unavailable'
                      : 'Connecting…'}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              This computer · <code className="select-all">{info.id}</code>
            </p>
            {info.state !== 'revoked' && (
              <>
                <h4 className="mt-4 border-t border-zinc-800 pt-3 text-sm font-medium">
                  Devices allowed to control this computer
                </h4>
                <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                  Allow a device to start pairing. Compare codes on both devices before granting shell and chat access.
                  Access is one-way.
                </p>
                {online && machines.length < 2 && (
                  <p className="mt-3 text-xs text-zinc-500">
                    Open the relay URL on your phone or enroll another desktop to see it here.
                  </p>
                )}
                {machines
                  .filter((m) => m.id !== 'local')
                  .map((m) => (
                    <div key={m.id}>
                      <label className="mt-2 flex cursor-pointer items-center gap-3 rounded-lg bg-zinc-900 px-3 py-2">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">
                            {m.name}{' '}
                            <span className="text-xs text-zinc-500">
                              {m.role === 'viewer'
                                ? 'Viewer'
                                : m.status === 'offline' && !Object.keys(m.links ?? {}).length
                                  ? 'Offline'
                                  : 'Desktop'}
                            </span>
                          </span>
                          <code className="block truncate text-xs text-zinc-500">{m.id}</code>
                        </span>
                        <span className="text-xs text-zinc-400">{m.allowed ? 'Allowed' : 'Allow'}</span>
                        <input
                          type="checkbox"
                          checked={!!m.allowed}
                          aria-label={'Allow access from ' + m.name}
                          onChange={(e) => {
                            setError('')
                            void window.machines
                              ?.allow(m.id, e.target.checked)
                              .catch(() => setError('Could not save access. Try again.'))
                          }}
                        />
                      </label>
                      {Object.entries(m.links ?? {}).map(([route, link]) => (
                        <PairDevice
                          key={route}
                          link={link}
                          confirm={() => void window.machines?.pair(route, 'confirm', link.code)}
                          reject={() => void window.machines?.pair(route, 'reject')}
                          retry={() => void window.machines?.pair(route, 'retry')}
                        />
                      ))}
                    </div>
                  ))}
              </>
            )}
            <div className="mt-4 flex justify-end text-xs">
              <button
                className="text-red-400"
                disabled={busy}
                onClick={() => {
                  if (confirm('Disconnect this computer and remove its enrollment?'))
                    void run(() => window.vide.webLeave())
                }}
              >
                Disconnect
              </button>
            </div>
          </>
        )}
        {(error || info.error) && (
          <p role="alert" className="mt-2 text-xs text-red-400">
            {error || info.error}
          </p>
        )}
      </div>
    </section>
  )
}

const inputCls =
  'w-full rounded-lg border border-zinc-700 bg-zinc-800/50 px-3 py-2 text-sm text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none focus:ring-1 focus:ring-zinc-600'

function Field({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <label className="block">
      <div className="mb-1 text-xs font-medium text-zinc-400">{label}</div>
      {children}
      {hint && <div className="mt-1 text-[11px] text-zinc-600">{hint}</div>}
    </label>
  )
}
