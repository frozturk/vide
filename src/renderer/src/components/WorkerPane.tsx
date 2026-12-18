import { draftStore } from '../drafts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WorkerPage, WorkerTab } from '../../../shared/chat'
import { openChat, selectAgent, syncState, toggleOverlay } from '../actions'
import { useStore } from '../store'
import { useChatSnapshot } from './Chat'
import { Decision, RichText } from './ChatCards'

const button =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40'
const drafts = draftStore('worker')

function Entry({ kind, text }: WorkerPage['events'][number]): React.JSX.Element | null {
  if (kind === 'user')
    return (
      <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-zinc-800 px-4 py-2.5 whitespace-pre-wrap">
        {text}
      </div>
    )
  if (kind === 'assistant' || kind === 'plan') return <RichText text={text} />
  if (kind === 'turn' && ['completed', 'inProgress'].includes(text)) return null
  if (kind === 'turn' || kind === 'notice') return <p className="text-sm text-zinc-400">{text}</p>
  return (
    <details className="min-w-0 text-[13px] text-zinc-400">
      <summary className="cursor-pointer truncate hover:text-white">
        {kind} · {text.split('\n', 1)[0]}
      </summary>
      <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-zinc-900 p-3 whitespace-pre-wrap">{text}</pre>
    </details>
  )
}

export function WorkerPane({ worker }: { worker: WorkerTab }): React.JSX.Element {
  const { scope, agentId } = worker
  const online = useStore((s) => s.machineActive && s.connection === 'online')
  const [error, setError] = useState('')
  const snapshot = useChatSnapshot(scope, online, setError)
  const job = snapshot?.jobs.find((j) => j.native && j.agentId === agentId)
  const approvals = snapshot?.approvals.filter((a) => a.agentId === agentId) ?? []
  const busy = ['starting', 'busy', 'waiting'].includes(worker.status)
  const [text, setText] = useState(drafts.get(agentId) ?? '')
  const [sending, setSending] = useState(false)
  const [page, setPage] = useState<WorkerPage>()
  const [loading, setLoading] = useState(false)
  const [retry, setRetry] = useState(0)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const revision = useRef(0)
  const disabled = !online || sending || !job
  const canRead = online && job?.resumable
  useEffect(() => {
    if (!canRead) {
      setLoading(false)
      return
    }
    const id = ++revision.current
    setLoading(true)
    window.vide
      .chatWorkerHistory(scope, agentId)
      .then((next) => {
        if (id === revision.current) setPage(next)
      })
      .catch((e) => {
        if (id !== revision.current) return
        setPage(undefined)
        if (!busy) setError(String(e))
      })
      .finally(() => {
        if (id === revision.current) setLoading(false)
      })
    return () => {
      revision.current++
    }
  }, [scope, agentId, canRead, busy, retry])

  async function older(): Promise<void> {
    if (!page?.nextBefore || loading) return
    const id = revision.current
    setLoading(true)
    try {
      const next = await window.vide.chatWorkerHistory(scope, agentId, page.nextBefore)
      if (id !== revision.current) return
      follow.current = false
      setPage({ ...next, events: [...next.events, ...page.events] })
    } catch (e) {
      if (id === revision.current) setError(String(e))
    } finally {
      if (id === revision.current) setLoading(false)
    }
  }
  useLayoutEffect(() => {
    if (scroll.current && (follow.current || approvals.length)) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [page, job?.reply, approvals.length, busy])

  async function act(action: () => Promise<void>): Promise<void> {
    if (disabled) return
    setSending(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(String(e))
    } finally {
      setSending(false)
    }
  }
  function submit(): void {
    if (busy || !text.trim()) return
    void act(async () => {
      follow.current = true
      await window.vide.chatWorkerSend(scope, agentId, text)
      drafts.set(agentId, '')
      setText('')
    })
  }
  const events = page?.preview ? [] : (page?.events ?? [])
  const references = useStore((s) => s.workspaces.find((w) => w.id === worker.workspaceId)?.references)
  const last = events.findLast((event) => event.kind === 'user' || event.kind === 'assistant')
  const showTask =
    !events.length ||
    (busy && events.findLast((event) => event.kind === 'user')?.text !== job?.task && !page?.nextBefore)
  return (
    <section
      aria-label="Worker conversation"
      className="flex h-full min-w-0 flex-col bg-zinc-950"
      style={{ paddingBottom: 'var(--kb-h)' }}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <button className="mr-auto text-xs text-zinc-400 hover:text-white" onClick={() => openChat(scope)}>
          ← Vide Chat
        </button>
        <button className={button} onClick={() => toggleOverlay('diff')}>
          View diff
        </button>
        {busy ? (
          <button
            className={button}
            disabled={disabled}
            onClick={() => void act(() => window.vide.chatStop(scope, agentId))}
          >
            Stop worker
          </button>
        ) : (
          job?.resumable && (
            <button
              className={button}
              disabled={disabled}
              onClick={() =>
                void act(async () => {
                  await window.vide.chatSwitch(scope, agentId, 'terminal')
                  await syncState()
                  selectAgent(agentId, 'click')
                })
              }
            >
              Continue in terminal
            </button>
          )
        )}
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70
        }}
      >
        <div className="mx-auto flex max-w-[740px] flex-col gap-3 px-4 py-5 text-[15px] leading-relaxed [overflow-wrap:anywhere] md:px-6">
          {references?.length ? (
            <div className="flex flex-wrap gap-2">
              {references.map((ref) => (
                <a
                  key={ref.url}
                  className={button}
                  href={ref.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={ref.title}
                >
                  {ref.id} ↗
                </a>
              ))}
            </div>
          ) : null}
          {page?.nextBefore && (
            <button className={button + ' self-center'} disabled={loading || !online} onClick={() => void older()}>
              Load earlier activity
            </button>
          )}
          {loading && <p className="text-xs text-zinc-500">Loading conversation…</p>}
          {page?.preview && (
            <p className="text-xs text-zinc-400">
              Only the latest reply is available.{' '}
              <button className="underline" onClick={() => setRetry(retry + 1)}>
                Retry
              </button>
            </p>
          )}
          {events.map((event, i) => (
            <Entry key={events.length - i} {...event} />
          ))}
          {job && showTask && <Entry kind="user" text={job.task} />}
          {job?.reply && (showTask || (busy && last?.text !== job.reply)) && (
            <Entry kind="assistant" text={job.reply} />
          )}
          <p role="status" className="text-xs text-zinc-400">
            {busy ? (approvals.length ? 'Needs input' : job?.activity || 'Working…') : job?.activity || worker.status}
          </p>
          {approvals.map((card) => (
            <Decision
              key={card.id}
              card={card}
              disabled={disabled}
              decide={(value) => void act(() => window.vide.chatDecide(scope, card.id, value))}
            />
          ))}
        </div>
      </div>
      <div
        className="mx-auto w-full max-w-[740px] px-4 pt-2 md:px-6"
        style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom))' }}
      >
        {error && (
          <div role="alert" className="mb-2 text-sm break-words text-red-400">
            {error}{' '}
            <button
              className="underline"
              onClick={() => {
                setError('')
                setRetry(retry + 1)
              }}
            >
              Reload history
            </button>
          </div>
        )}
        <form
          className="flex items-end gap-2 rounded-2xl border border-zinc-800 bg-zinc-900 p-2"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <textarea
            rows={2}
            maxLength={16000}
            className="min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-base outline-none"
            aria-label="Message worker"
            value={text}
            placeholder={busy ? 'Draft a follow-up…' : 'Message this worker…'}
            disabled={sending}
            onChange={(e) => {
              setText(e.target.value)
              drafts.set(agentId, e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
          />
          <button className={button} disabled={disabled || busy || !text.trim()}>
            Send
          </button>
        </form>
      </div>
    </section>
  )
}
