import { runtime } from '../runtime'
import { draftStore } from '../drafts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Attach, ChatJobsContext, Decision, JobCard, Options, RichText } from './ChatCards'
import { chatRows, type CallGroup } from '../chatRows'
import type { Attachment, ChatSettings, ChatMessage, ChatSnapshot } from '../../../shared/chat'
import { closeChat, openChat, selectAgent, selectWorker, selectWorkspace, toggleOverlay } from '../actions'
import { useStore } from '../store'
import { StatusMark } from './StatusMark'
import { Spinner } from './Spinner'
import { MachineBadge } from './Machines'
import logo from '../assets/v-white.svg'

function BubbleIcon(): React.JSX.Element {
  return (
    <svg
      aria-hidden
      className="h-4 w-4"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path d="M5 3.5h10a3 3 0 0 1 3 3V12a3 3 0 0 1-3 3H9l-5 3v-3.2A3 3 0 0 1 2 12V6.5a3 3 0 0 1 3-3Z" />
      <path d="M6 8h8M6 11h5" />
    </svg>
  )
}

export function ChatButton({ label = false }: { label?: boolean }): React.JSX.Element {
  const last = useStore((s) => (s.projects.some((p) => p.id === s.lastChat) ? s.lastChat : 'all'))
  const current = useStore((s) => s.chatScope)
  const pending = useStore((s) => Object.keys(s.chatPending).find((key) => s.chatPending[key]))
  return (
    <button
      aria-label="Vide Chat"
      title="Vide Chat"
      onClick={() => openChat(label ? 'all' : (pending ?? last))}
      className={`relative flex shrink-0 items-center gap-2 rounded-lg text-zinc-300 hover:bg-zinc-800 hover:text-white ${label ? 'w-full px-2.5 py-2 text-sm' : 'h-9 w-9 justify-center md:h-6 md:w-7'} ${label && current === 'all' ? 'bg-zinc-800' : ''}`}
    >
      <BubbleIcon />
      {label && 'Vide Chat'}
      {pending && <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-amber-400" />}
    </button>
  )
}

export function ChatBar({ scope }: { scope: string }): React.JSX.Element {
  const projects = useStore((s) => s.projects)
  const pending = useStore((s) => s.chatPending)
  const machineActive = useStore((s) => s.machineActive)
  const compact = useStore((s) => s.compact)
  const attention = useStore(
    (s) =>
      s.workerTabs.some((w) => w.status === 'waiting') ||
      s.agents.some((a) => s.statuses[a.id] === 'waiting' || s.unread[a.id])
  )
  const interactive = { WebkitAppRegion: 'no-drag' } as React.CSSProperties
  return (
    <header
      className="fixed top-0 z-20 flex items-center gap-2 border-b border-zinc-800 bg-zinc-900 pr-3 text-sm"
      style={
        {
          height: 'var(--toolbar-h)',
          paddingTop: 'env(safe-area-inset-top)',
          left: 'env(titlebar-area-x, 0px)',
          width: 'env(titlebar-area-width, 100%)',
          paddingLeft: runtime.nativeWindow && /mac/i.test(navigator.platform) ? 86 : 12,
          WebkitAppRegion: runtime.nativeWindow && machineActive ? 'drag' : undefined
        } as React.CSSProperties
      }
    >
      {compact && (
        <button
          aria-label="Workspaces"
          onClick={() => useStore.setState({ drawerOpen: true })}
          className="relative -ml-2 flex h-10 w-10 shrink-0 items-center justify-center"
          style={interactive}
        >
          <svg
            className="h-5 w-5"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          >
            <path d="M3.5 6h13M3.5 10h13M3.5 14h8" />
          </svg>
          {attention && <span className="absolute top-2 right-1 h-2 w-2 rounded-full bg-amber-400" />}
        </button>
      )}
      <MachineBadge />
      {!compact && <BubbleIcon />}
      <span className="shrink-0 font-semibold">Vide Chat</span>
      <span className="text-zinc-600">/</span>
      <select
        aria-label="Chat scope"
        className="min-w-0 max-w-[46%] truncate rounded bg-zinc-900 py-1 text-zinc-300"
        style={interactive}
        value={scope}
        onChange={(e) => openChat(e.target.value)}
      >
        <option value="all">All projects{pending.all ? ' • pending' : ''}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {projects.some((x) => x.id !== p.id && x.name === p.name) ? p.rootPath : p.name}
            {pending[p.id] ? ' • pending' : ''}
          </option>
        ))}
      </select>
      <button
        className="ml-auto shrink-0 rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white"
        style={interactive}
        onClick={closeChat}
      >
        Terminals
      </button>
    </header>
  )
}

function ToolCalls({ group }: { group: CallGroup }): React.JSX.Element {
  const { sources, count, tools } = group
  const style = 'ml-[30px] -my-1.5 min-w-0 text-[13px] leading-5 text-zinc-400 [overflow-wrap:anywhere]'
  if (count === 1)
    return (
      <div className={style}>
        <Message message={tools[0].message} />
      </div>
    )
  return (
    <details className={style + ' group'}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 py-0.5 hover:text-zinc-200">
        {count} tool calls · {sources.join(', ')}
        <svg
          aria-hidden
          className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="m6 3.5 4.5 4.5L6 12.5" />
        </svg>
      </summary>
      <ol className="my-1 space-y-0.5 border-l border-zinc-700 pl-3">
        {tools.map(({ message, count }, i) => (
          <li key={i} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <Message message={message} />
            </div>
            {count > 1 && <span className="text-zinc-500">×{count}</span>}
          </li>
        ))}
      </ol>
    </details>
  )
}

function Message({ message }: { message: ChatMessage }): React.JSX.Element {
  const { text, role, workspaceId, agentId } = message
  const workspace = useStore((s) => s.workspaces.find((w) => w.id === workspaceId))
  const live = useStore((s) => agentId && s.agents.some((a) => a.id === agentId))
  const worker = useStore((s) => agentId && s.workerTabs.some((w) => w.agentId === agentId))
  if (role === 'notice')
    return (
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-zinc-400">
        {message.detail || message.patches?.length ? (
          <details className="w-full min-w-0">
            <summary className="cursor-pointer hover:text-zinc-200">{text}</summary>
            {message.detail && <div className="my-2 whitespace-pre-wrap">{message.detail}</div>}
            {message.patches?.map((file) => (
              <pre className="chat-patch mt-2" key={file.path}>
                {file.patch.split('\n').map((line, i) => (
                  <span
                    key={i}
                    className={line.startsWith('+') ? 'text-emerald-400' : line.startsWith('-') ? 'text-red-400' : ''}
                  >
                    {line}
                    {'\n'}
                  </span>
                ))}
              </pre>
            ))}
          </details>
        ) : (
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</span>
        )}
        {workspace && (
          <>
            <button
              className="rounded border border-zinc-700 px-2 py-1 hover:text-white"
              onClick={() =>
                live && agentId
                  ? selectAgent(agentId, 'click')
                  : worker && agentId
                    ? selectWorker(agentId)
                    : selectWorkspace(workspace.id, 'click')
              }
            >
              Open {live ? 'terminal' : worker ? 'worker' : 'workspace'}
            </button>
            <button
              className="rounded border border-zinc-700 px-2 py-1 hover:text-white"
              onClick={() => {
                selectWorkspace(workspace.id, 'click')
                toggleOverlay('diff')
              }}
            >
              View diff
            </button>
          </>
        )}
      </div>
    )
  if (role === 'user')
    return (
      <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-zinc-800 px-4 py-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {message.attachments?.map((name, i) => (
          <div key={i} className="text-xs text-zinc-400">
            {name}
          </div>
        ))}
        {text}
      </div>
    )
  return (
    <div className="flex items-start gap-2.5">
      <img alt="Vide" src={logo} className="mt-0.5 h-5 w-5 shrink-0" />
      <RichText text={text} />
    </div>
  )
}

function AgentUpdates({ scope }: { scope: string }): React.JSX.Element | null {
  const agents = useStore((s) => s.agents)
  const statuses = useStore((s) => s.statuses)
  const unread = useStore((s) => s.unread)
  const replies = useStore((s) => s.replies)
  const projects = useStore((s) => s.projects)
  const workspaces = useStore((s) => s.workspaces)
  const updates = agents.flatMap((agent) => {
    const status = statuses[agent.id]
    const workspace = workspaces.find((w) => w.id === agent.workspaceId)
    if (!workspace || (scope !== 'all' && workspace.projectId !== scope)) return []
    if (status !== 'waiting' && !(status === 'idle' && unread[agent.id])) return []
    const project = projects.find((p) => p.id === workspace.projectId)
    const name = scope === 'all' ? project?.name + '/' + workspace.name : workspace.name
    return (
      <button
        key={agent.id}
        onClick={() => selectAgent(agent.id, 'click')}
        className="flex max-w-[85%] shrink-0 items-center gap-1.5 rounded-lg bg-zinc-900 px-2.5 py-2 text-xs hover:bg-zinc-800"
      >
        <StatusMark status={status} unread />
        <span className="max-w-40 shrink-0 truncate">
          {name} · {agent.kindId}
        </span>
        <span className={status === 'waiting' ? 'text-amber-400' : 'truncate text-zinc-400'}>
          {status === 'waiting' ? 'Needs input' : replies[agent.id]?.text || 'New reply'}
        </span>
      </button>
    )
  })
  if (!updates.length) return null
  return (
    <div
      aria-label="Agent updates"
      className="no-scrollbar flex shrink-0 gap-2 overflow-x-auto border-b border-zinc-800 p-2"
    >
      {updates}
    </div>
  )
}

const drafts = draftStore('chat')

export function useChatSnapshot(
  scope: string,
  online: boolean,
  setError: (message: string) => void
): ChatSnapshot | undefined {
  const [snapshot, setSnapshot] = useState<ChatSnapshot>()
  useEffect(() => {
    if (!online) return
    setError('')
    let disposed = false
    let loading = false
    let again = false
    async function refresh(): Promise<void> {
      if (loading) {
        again = true
        return
      }
      loading = true
      try {
        const data = await window.vide.chatGet(scope)
        if (!disposed) setSnapshot(data)
      } catch (e) {
        if (!disposed) setError(String(e))
      } finally {
        loading = false
        if (!disposed && again) {
          again = false
          void refresh()
        }
      }
    }
    const off = window.vide.onChatChanged((update) => {
      if (update.scope !== scope) return
      const activity = update.activity
      if (activity) {
        setSnapshot(
          (prev) =>
            prev && {
              ...prev,
              jobs: prev.jobs.map((job) =>
                job.agentId === activity.agentId ? { ...job, activity: activity.label } : job
              )
            }
        )
        return
      }
      const message = update.streaming
      if (!message || loading) return void refresh()
      setSnapshot((prev) =>
        prev && prev.messages.at(-1)?.role === 'assistant'
          ? { ...prev, messages: [...prev.messages.slice(0, -1), message] }
          : prev
      )
    })
    void refresh()
    return () => {
      disposed = true
      off()
    }
  }, [scope, online, setError])

  return snapshot
}

export function Chat({
  scope,
  startup = false,
  children
}: {
  scope: string
  startup?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const projects = useStore((s) => s.projects)
  const workspaces = useStore((s) => s.workspaces)
  const connection = useStore((s) => s.connection)
  const active = useStore((s) => s.machineActive)
  const compact = useStore((s) => s.compact)
  const project = projects.find((p) => p.id === scope)
  const [error, setError] = useState('')
  const online = active && connection === 'online'
  const snapshot = useChatSnapshot(scope, online, setError)
  const [text, setText] = useState(drafts.get(scope) ?? '')
  const [options, setOptions] = useState<ChatSettings>()
  const [files, updateFiles] = useState<Attachment[]>(() => drafts.files(scope))
  function setFiles(next: Attachment[]) {
    drafts.setFiles(scope, next)
    updateFiles(next)
  }
  const settings = options ?? snapshot?.settings ?? {}
  const jobs = snapshot?.jobs ?? []
  const [sending, setSending] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const follow = useRef(true)
  const running = snapshot?.running
  const queue = snapshot?.queue ?? []
  const [mode, setMode] = useState<'queue' | 'steer'>(() =>
    localStorage.getItem('vide.followUp') === 'queue' ? 'queue' : 'steer'
  )
  const canSteer = !!snapshot?.canSteer && !options
  const delivery = canSteer ? mode : 'queue'
  const waiting = !!snapshot?.approvals.length
  const empty = snapshot && !snapshot.messages.length
  const showLauncher = startup || (children && empty && !jobs.length && !waiting && !running)
  const mention = text.match(/(?:^|\s)@([^\s]*)$/)
  const matches = mention
    ? workspaces.filter(
        (w) => (scope === 'all' || scope === w.projectId) && w.name.toLowerCase().includes(mention[1].toLowerCase())
      )
    : []

  useLayoutEffect(() => {
    if (scroll.current && (follow.current || waiting)) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [snapshot, waiting, error])
  useLayoutEffect(() => {
    if (!input.current) return
    input.current.style.height = 'auto'
    input.current.style.height = Math.min(input.current.scrollHeight, 144) + 'px'
  }, [text])

  function draft(value: string): void {
    drafts.set(scope, value)
    setText(value)
  }
  async function act(action: () => Promise<void>): Promise<void> {
    if (sending || !online) return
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
  function newChat(): void {
    const message = jobs.some((job) => !job.native)
      ? 'Clear this chat and stop tracking terminal tasks? Terminal agents will keep running.'
      : 'Clear this chat in Vide and start a new conversation?'
    if (confirm(message)) void act(() => window.vide.chatReset(scope))
  }
  function submit(invert = false): void {
    if (!text.trim() || !snapshot) return
    follow.current = true
    void act(async () => {
      const action = invert && canSteer ? (mode === 'queue' ? 'steer' : 'queue') : delivery
      await window.vide.chatSend(scope, text, settings, files, action)
      setFiles([])
      setOptions(undefined)
      if (drafts.get(scope) === text) draft('')
      if (startup && !useStore.getState().chatScope && !useStore.getState().agents.length) openChat(scope)
      else if (!compact) input.current?.focus()
    })
  }
  const quick = ['Which agents need my input?', 'Give me a daily summary', 'Start a new coding task']
  return (
    <section
      aria-label={startup ? 'Start' : 'Chat conversation'}
      className="flex h-full flex-col bg-zinc-950"
      style={startup ? { paddingBottom: 'var(--kb-h)' } : undefined}
    >
      {showLauncher ? (
        <div className="min-h-0 flex-1">{children}</div>
      ) : (
        <ChatJobsContext.Provider value={jobs}>
          <AgentUpdates scope={scope} />
          <div
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
            ref={scroll}
            onScroll={(e) => {
              const el = e.currentTarget
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70
            }}
          >
            <div className="mx-auto flex min-h-full w-full max-w-[740px] flex-col gap-4 px-4 py-5 text-[15px] leading-relaxed md:px-6">
              {!snapshot && !error && (
                <div className="m-auto">
                  <Spinner size={18} />
                </div>
              )}
              {empty && (
                <div className="my-auto py-4">
                  <img
                    alt=""
                    src={logo}
                    className="mb-4 h-10 w-10 rounded-xl border border-zinc-700 bg-zinc-900 p-1.5"
                  />
                  <h1 className="text-2xl font-semibold tracking-tight text-white [overflow-wrap:anywhere]">
                    {project ? project.name : 'All projects'}
                  </h1>
                  <p className="mt-1 mb-6 text-sm text-zinc-400">
                    Ask about your agents, review changes or delegate work.
                  </p>
                  <div className="flex flex-col items-start gap-2">
                    {quick.map((q, i) => (
                      <button
                        key={q}
                        className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-left text-sm text-zinc-300 hover:border-zinc-600 hover:text-white"
                        onClick={() => {
                          draft(i === 2 ? 'Start a new task to ' : q)
                          input.current?.focus()
                        }}
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {chatRows(snapshot?.messages ?? [], jobs).map((row, i) => {
                if (row.role === 'calls') return <ToolCalls key={row.turn ?? i} group={row} />
                if (row.role !== 'worker') return <Message key={i} message={row} />
                const { job } = row
                return (
                  <JobCard
                    key={job.agentId}
                    job={job}
                    notice={row.text}
                    scope={scope}
                    disabled={!online || sending}
                    stop={() => void act(() => window.vide.chatStop(scope, job.agentId))}
                    draft={(value) => {
                      draft(value)
                      input.current?.focus()
                    }}
                  />
                )
              })}
              {snapshot?.messages.at(-1)?.retry && !running && (
                <button
                  className="self-start rounded-lg border border-zinc-700 px-3 py-1 text-sm"
                  onClick={() => {
                    const previous = [...snapshot.messages].reverse().find((m) => m.role === 'user')
                    if (previous) {
                      draft(previous.text)
                      input.current?.focus()
                    }
                  }}
                >
                  Retry last prompt
                </button>
              )}
              {snapshot?.approvals.map((a) => (
                <Decision
                  key={a.id}
                  card={a}
                  disabled={sending || !online}
                  decide={(value) => void act(() => window.vide.chatDecide(scope, a.id, value))}
                />
              ))}
              {running && !waiting && (
                <div className="flex items-center gap-2 text-sm text-zinc-400" role="status">
                  <Spinner size={12} />
                  Working…
                </div>
              )}
            </div>
          </div>
        </ChatJobsContext.Provider>
      )}
      <div
        className="relative mx-auto w-full max-w-[740px] shrink-0 px-3 pt-2 md:px-6"
        style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom))' }}
      >
        {error && (
          <div role="alert" className="mb-2 max-h-20 overflow-y-auto text-sm break-words text-red-400">
            {error}
          </div>
        )}
        {matches.length > 0 && (
          <div className="absolute right-4 bottom-full left-4 max-h-44 overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 p-1 shadow-xl">
            {matches.map((w) => {
              const label = projects.find((p) => p.id === w.projectId)?.name + '/' + w.name
              return (
                <button
                  key={w.id}
                  className="block w-full truncate rounded-lg px-3 py-2 text-left text-sm hover:bg-zinc-800"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    draft(text.slice(0, text.lastIndexOf('@')) + '@' + (scope === 'all' ? label : w.name) + ' ')
                    input.current?.focus()
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>
        )}
        {queue.length > 0 && (
          <div
            aria-label="Queued messages"
            className="mb-2 max-h-32 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/80 px-3 py-1 text-xs"
          >
            {!running && <p className="py-1 text-amber-400">Queue paused. Send a message to resume.</p>}
            {queue.map((q) => (
              <div key={q.id} className="flex items-center gap-2">
                <span className="text-zinc-500">{q.delivering ? 'Sending' : 'Queued'}</span>
                <span title={[q.text, ...q.files].join('\n')} className="min-w-0 flex-1 truncate">
                  {q.files.length ? '+' + q.files.length + ' · ' : ''}
                  {q.text}
                </span>
                {!q.delivering && (
                  <>
                    {(snapshot?.canSteer || !running) && (
                      <button
                        className="py-2 text-sky-300"
                        disabled={sending || !online}
                        onClick={() => void act(() => window.vide.chatQueue(scope, q.id, running ? 'steer' : 'send'))}
                      >
                        {running ? 'Steer' : 'Send now'}
                      </button>
                    )}
                    <button
                      aria-label="Remove queued message"
                      className="px-2 py-1 text-lg text-zinc-400"
                      disabled={sending || !online}
                      onClick={() => void act(() => window.vide.chatQueue(scope, q.id, 'remove'))}
                    >
                      ×
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="mb-2 flex gap-2 overflow-x-auto">
            {files.map((file, i) => (
              <button
                key={i}
                title="Remove attachment"
                className="flex shrink-0 items-center gap-2 rounded-lg border border-zinc-700 px-2 py-1 text-xs"
                onClick={() => setFiles(files.filter((_, n) => n !== i))}
              >
                {file.type === 'image' && <img alt="" className="h-8 w-8 rounded object-cover" src={file.data} />}
                <span className="max-w-36 truncate">{file.name}</span> ×
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2 rounded-[22px] border border-zinc-700 bg-zinc-900 p-2 pl-4 focus-within:border-zinc-500">
          <Attach files={files} change={setFiles} error={setError} />
          <textarea
            value={text}
            ref={input}
            rows={1}
            autoFocus={!compact}
            maxLength={16000}
            className="min-w-0 flex-1 resize-none py-1.5 text-base leading-6 text-zinc-100 outline-none placeholder:text-zinc-500"
            aria-label="Message Vide"
            placeholder={running ? 'Add a follow-up' : 'Message Vide or @ a workspace'}
            enterKeyHint="send"
            onChange={(e) => draft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit(e.ctrlKey || e.metaKey)
              }
            }}
          />
          {running && (
            <button
              aria-label="Stop"
              disabled={!online || sending}
              onClick={() => void act(() => window.vide.chatStop(scope))}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-700"
            >
              <span className="h-3 w-3 rounded-sm bg-current" />
            </button>
          )}
          {(!running || text.trim()) && (
            <button
              aria-label={running ? (delivery === 'queue' ? 'Queue message' : 'Steer now') : 'Send'}
              disabled={!online || sending || !snapshot || !text.trim()}
              onClick={() => submit()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-zinc-900 disabled:bg-zinc-800 disabled:text-zinc-500"
            >
              <svg
                className="h-5 w-5"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M10 16V4m-5 5 5-5 5 5" />
              </svg>
            </button>
          )}
        </div>
        <div className="mt-2 flex justify-between px-3 text-xs text-zinc-500">
          <Options
            provider={snapshot?.provider ?? 'Codex'}
            settings={settings}
            change={setOptions}
            mcpIssues={snapshot?.mcpIssues}
          />
          {running && (
            <select
              aria-label="Follow-up mode"
              value={delivery}
              disabled={!canSteer}
              className="shrink-0 bg-zinc-950 text-zinc-300"
              onChange={(e) => {
                const next = e.target.value === 'queue' ? 'queue' : 'steer'
                setMode(next)
                localStorage.setItem('vide.followUp', next)
              }}
            >
              <option value="steer">Steer now</option>
              <option value="queue">Queue next</option>
            </select>
          )}
          {startup && (
            <button className="shrink-0 hover:text-white" onClick={() => openChat(scope)}>
              {waiting ? 'Needs input' : running ? 'View reply' : 'All projects'} ↗
            </button>
          )}
          {!startup && !empty && snapshot && !running && (
            <button
              disabled={!!queue.length || !online}
              className="hover:text-white disabled:opacity-40"
              onClick={newChat}
            >
              New chat
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
