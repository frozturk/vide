import { runtime } from '../runtime'
import { createContext, memo, useContext, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ATTACHMENT_LIMIT,
  type Attachment,
  type ChatApproval,
  type ChatModel,
  type ChatSettings,
  type Job,
  type McpIssue
} from '../../../shared/chat'
import { selectAgent, selectWorker, selectWorkspace, syncState, toggleOverlay } from '../actions'
import { useStore } from '../store'
import { ChatAlerts } from './ChatAlerts'

const button =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40'

export const ChatJobsContext = createContext<Job[]>([])

function LocalLink({
  type,
  id,
  children
}: {
  type: string
  id: string
  children?: React.ReactNode
}): React.JSX.Element {
  const jobs = useContext(ChatJobsContext)
  const terminal = useStore((s) => (type === 'agent' ? s.agents.find((a) => a.id === id) : undefined))
  const job = type === 'agent' ? jobs.find((j) => j.native && j.agentId === id) : undefined
  const tab = useStore((s) => s.workerTabs.find((w) => w.agentId === job?.agentId))
  const workspaceId = type === 'agent' ? (terminal?.workspaceId ?? job?.workspaceId) : id
  const workspace = useStore((s) =>
    s.workspaces.find((w) => w.id === workspaceId && (s.chatScope === 'all' || w.projectId === s.chatScope))
  )
  if (!workspace)
    return (
      <span className="text-zinc-500" title="Unavailable in this chat">
        {children}
      </span>
    )
  function open(): void {
    if (terminal) return selectAgent(terminal.id, 'click')
    if (tab) return selectWorker(tab.agentId)
    if (job) {
      const card = document.getElementById('chat-job-' + id)
      if (!card) return selectWorkspace(job.workspaceId, 'click')
      card.focus({ preventScroll: true })
      card.scrollIntoView({ block: 'center' })
      return
    }
    selectWorkspace(id, 'click')
    if (type === 'diff') toggleOverlay('diff')
  }
  return (
    <button
      type="button"
      className="inline rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[13px] leading-5 text-zinc-200 hover:bg-zinc-800"
      title={workspace.name + ' · ' + type}
      onClick={open}
    >
      {children}
    </button>
  )
}

function ChatLink({ href, children }: { href?: string; children?: React.ReactNode }): React.JSX.Element {
  const local = href?.match(/^#(workspace|diff|agent)\/([\w-]+)$/)
  if (local)
    return (
      <LocalLink type={local[1]} id={local[2]}>
        {children}
      </LocalLink>
    )
  if (href && /^https?:\/\//i.test(href))
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-sky-400 underline">
        {children}
      </a>
    )
  return <span>{children}</span>
}

export const RichText = memo(function RichText({ text }: { text: string }) {
  return (
    <div className="chat-text min-w-0 [overflow-wrap:anywhere]">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ChatLink
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})

export function Decision({
  card,
  disabled,
  decide
}: {
  card: ChatApproval
  disabled: boolean
  decide: (value: string | boolean) => void
}): React.JSX.Element {
  const [answer, setAnswer] = useState('')
  const [trust, setTrust] = useState(false)
  if (card.script) {
    const retry = card.script === 'retry'
    const running = card.script === 'running'
    return (
      <div className="min-w-0 rounded-2xl border border-zinc-700 bg-zinc-900 p-4">
        <div className={`text-xs font-medium ${retry ? 'text-red-400' : 'text-amber-400'}`}>
          {retry ? 'Script failed' : running ? 'Running workspace script' : 'Review workspace script'}
        </div>
        <h3 className="mt-1 font-medium [overflow-wrap:anywhere]">{card.title}</h3>
        <pre className="my-3 max-h-40 overflow-auto rounded-lg bg-zinc-950 p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          {card.command}
        </pre>
        <div
          className={`mb-4 max-h-48 overflow-auto whitespace-pre-wrap text-zinc-300 [overflow-wrap:anywhere] ${retry ? 'font-mono text-xs' : 'text-sm'}`}
        >
          {card.text}
        </div>
        {card.script === 'approve' && (
          <label className="mb-4 flex items-start gap-2 text-xs text-zinc-300">
            <input type="checkbox" checked={trust} disabled={disabled} onChange={(e) => setTrust(e.target.checked)} />
            Trust this command in this project until Vide quits, even if worktree files change.
          </label>
        )}
        <div className="flex gap-2">
          {!running && (
            <button
              className="rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-950 disabled:opacity-50"
              disabled={disabled}
              onClick={() => decide(retry ? 'retry' : trust ? 'trust' : 'run')}
            >
              {retry ? 'Retry' : trust ? 'Trust and run' : 'Run once'}
            </button>
          )}
          <button className={button} disabled={disabled} onClick={() => decide(false)}>
            {running ? 'Stop script' : 'Cancel'}
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="rounded-2xl border border-amber-600/40 bg-zinc-900 p-4">
      <div className="text-xs font-medium text-amber-400">
        {card.question ? 'Needs your input' : 'Approval required'}
      </div>
      <h3 className="mt-1 font-medium [overflow-wrap:anywhere]">{card.title}</h3>
      <div className="my-3 max-h-52 overflow-auto text-sm whitespace-pre-wrap text-zinc-300 [overflow-wrap:anywhere]">
        {card.text}
      </div>
      {card.question ? (
        <>
          {card.question.options?.map((option, i) => (
            <button
              key={i}
              disabled={disabled}
              onClick={() => decide(option.label)}
              className={button + ' mb-2 block w-full text-left [overflow-wrap:anywhere]'}
            >
              <strong className="text-sm">{option.label}</strong>
              {option.description && <span className="mt-1 block text-zinc-400">{option.description}</span>}
            </button>
          ))}
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (answer.trim()) decide(answer.trim())
            }}
          >
            <input
              aria-label="Your answer"
              className="min-w-0 flex-1 rounded-lg bg-zinc-950 px-3 py-2 text-base"
              value={answer}
              maxLength={8000}
              placeholder="Your answer"
              onChange={(e) => setAnswer(e.target.value)}
            />
            <button disabled={disabled || !answer.trim()} className={button}>
              Reply
            </button>
            <button type="button" disabled={disabled} className={button} onClick={() => decide('')}>
              Skip
            </button>
          </form>
        </>
      ) : (
        <div className="flex gap-2">
          {[true, false].map((allow) => (
            <button
              key={String(allow)}
              disabled={disabled}
              className={`rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50 ${allow ? 'bg-zinc-100 text-zinc-950' : 'bg-zinc-800 text-zinc-200'}`}
              onClick={() => decide(allow)}
            >
              {allow ? 'Approve' : 'Decline'}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function JobCard({
  job,
  notice,
  stop,
  draft,
  scope,
  disabled
}: {
  job: Job
  notice: string
  stop: () => void
  draft: (value: string) => void
  scope: string
  disabled: boolean
}): React.JSX.Element {
  const [reply, setReply] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  async function send(terminal: boolean): Promise<void> {
    if (sending || disabled) return
    setSending(true)
    setError('')
    try {
      if (terminal) {
        await window.vide.chatSwitch(scope, job.agentId, 'terminal')
        await syncState()
        selectAgent(job.agentId, 'click')
      } else {
        await window.vide.chatWorkerSend(scope, job.agentId, reply)
        setReply('')
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setSending(false)
    }
  }
  const workspace = useStore((s) => s.workspaces.find((w) => w.id === job.workspaceId))
  const live = useStore((s) => s.agents.some((a) => a.id === job.agentId))
  const tab = useStore((s) => s.workerTabs.find((w) => w.agentId === job.agentId))
  const busy = ['starting', 'busy', 'waiting'].includes(job.status)
  const tone =
    job.status === 'waiting' || job.status === 'unconfirmed'
      ? 'text-amber-400'
      : job.status === 'failed'
        ? 'text-red-400'
        : busy
          ? 'text-sky-400'
          : 'text-zinc-400'
  const [expanded, setExpanded] = useState(false)
  const project = useStore((s) => s.projects.find((p) => p.id === workspace?.projectId))
  const name = scope === 'all' && project ? project.name + ' / ' + job.name : job.name
  const label =
    job.status === 'waiting'
      ? 'Needs input'
      : busy
        ? job.activity || 'Working'
        : job.status === 'finished'
          ? 'Run ended'
          : job.status
  return (
    <article
      id={'chat-job-' + job.agentId}
      tabIndex={-1}
      className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/60 p-2 text-sm [overflow-wrap:anywhere] focus:ring-1 focus:ring-sky-500"
    >
      <div className="flex items-center gap-2">
        <button
          className="flex min-w-0 flex-1 items-center gap-2 px-1 py-1 text-left hover:text-white"
          title={notice}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <svg
            aria-hidden
            className={'h-3 w-3 shrink-0 text-zinc-500 ' + (expanded ? 'rotate-90' : '')}
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="m4 2 4 4-4 4" />
          </svg>
          <strong className="truncate">{name}</strong>
          <span className={'max-w-[48%] shrink-0 truncate text-xs ' + tone}>{label}</span>
        </button>
        {live ? (
          <button className={button} onClick={() => selectAgent(job.agentId, 'click')}>
            Open terminal
          </button>
        ) : workspace && tab ? (
          <button className={button} onClick={() => selectWorker(job.agentId)}>
            Open worker
          </button>
        ) : (
          workspace && (
            <button className={button} onClick={() => selectWorkspace(workspace.id, 'click')}>
              Open workspace
            </button>
          )
        )}
      </div>
      {expanded && (
        <div className="space-y-2 px-1 pt-2 text-zinc-400">
          <p className="text-xs">{notice}</p>
          <div className="whitespace-pre-wrap">{job.task}</div>
          {job.reply && <RichText text={job.reply} />}
          {!busy && job.activity && <p>{job.activity}</p>}
          <div className="flex flex-wrap gap-2">
            {workspace?.references?.map((ref) => (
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
            {workspace && (
              <button
                className={button}
                onClick={() => {
                  selectWorkspace(job.workspaceId, 'click')
                  toggleOverlay('diff')
                }}
              >
                View diff
              </button>
            )}
            {busy ? (
              <button className={button} disabled={disabled} onClick={stop}>
                {job.native ? 'Stop worker' : 'Stop tracking'}
              </button>
            ) : (
              workspace &&
              (job.native ? (
                job.resumable && (
                  <button className={button} disabled={disabled || sending} onClick={() => void send(true)}>
                    Continue in terminal
                  </button>
                )
              ) : (
                <button className={button} onClick={() => draft(`Ask @${job.name} to `)}>
                  Follow up
                </button>
              ))
            )}
          </div>
          {!busy && workspace && job.native && !tab && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (reply.trim()) void send(false)
              }}
            >
              <input
                className="min-w-0 flex-1 rounded-lg bg-zinc-950 px-3 py-2 text-base"
                aria-label={'Message ' + job.name}
                placeholder="Message this worker directly"
                value={reply}
                maxLength={16000}
                disabled={disabled || sending}
                onChange={(e) => setReply(e.target.value)}
              />
              <button className={button} disabled={disabled || sending || !reply.trim()}>
                Send
              </button>
            </form>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {error}
        </p>
      )}
    </article>
  )
}

export function Options({
  settings,
  change,
  provider,
  mcpIssues = []
}: {
  settings: ChatSettings
  change: (s: ChatSettings) => void
  provider: string
  mcpIssues?: McpIssue[]
}): React.JSX.Element {
  const [show, setShow] = useState(false)
  const [models, setModels] = useState<ChatModel[]>()
  const [error, setError] = useState('')
  const selected = models?.find((m) => m.id === settings.model)
  function toggle(): void {
    setShow(!show)
    if (!show && !models) {
      setError('')
      window.vide
        .chatModels()
        .then(setModels)
        .catch((err) => setError(String(err)))
    }
  }
  return (
    <>
      <button
        className="min-w-0 truncate hover:text-white"
        aria-expanded={show}
        aria-label="Chat settings"
        onClick={toggle}
      >
        {settings.model || provider}
        {settings.effort && ' · ' + settings.effort} ▾
      </button>
      {show && (
        <div className="absolute inset-x-3 bottom-full z-10 max-h-[60dvh] overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-900 p-4 text-sm text-zinc-200 shadow-xl">
          <div className="mb-3 flex justify-between">
            <strong>Chat settings</strong>
            <button onClick={toggle}>Done</button>
          </div>
          {error && <p className="mb-2 text-xs text-amber-400">{error}</p>}
          <div className="mb-3 flex gap-2">
            <select
              aria-label="Model"
              className="min-w-0 flex-1 rounded-lg bg-zinc-800 p-2"
              value={settings.model ?? ''}
              onChange={(e) => change({ ...settings, model: e.target.value || undefined, effort: undefined })}
            >
              <option value="">{models || error ? provider + ' default' : 'Loading models…'}</option>
              {models?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Reasoning effort"
              className="rounded-lg bg-zinc-800 p-2"
              disabled={!selected}
              value={settings.effort ?? ''}
              onChange={(e) => change({ ...settings, effort: e.target.value || undefined })}
            >
              <option value="">Effort</option>
              {selected?.efforts.map((effort) => (
                <option key={effort}>{effort}</option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={settings.native === true}
              onChange={(e) => change({ ...settings, native: e.target.checked })}
            />
            Run new Codex workers in chat
          </label>
          <label className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={settings.summarize !== false}
              onChange={(e) => change({ ...settings, summarize: e.target.checked })}
            />
            Summarize each group when finished
          </label>
          <p className="mt-2 text-xs text-zinc-400">
            Applies to your next message. Each summary uses one extra model turn.
          </p>
          {mcpIssues.length > 0 && (
            <section className="mt-3 border-t border-zinc-800 pt-3">
              <h3 className="font-medium">MCP connections</h3>
              <ul className="mt-1 space-y-1 text-xs text-zinc-400">
                {mcpIssues.map(({ server, reason }) => (
                  <li key={server} className="[overflow-wrap:anywhere]">
                    <span className="text-zinc-200">{server}</span> ·{' '}
                    {reason === 'sign-in' ? 'Sign in again through Codex' : 'Connection failed'}
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-zinc-400">Vide retries on your next message.</p>
            </section>
          )}
          {runtime.viewer && <ChatAlerts />}
        </div>
      )}
    </>
  )
}

export function Attach({
  files,
  change,
  error
}: {
  files: Attachment[]
  change: (files: Attachment[]) => void
  error: (e: string) => void
}): React.JSX.Element {
  const ref = useRef<HTMLInputElement>(null)
  async function read(list: File[]): Promise<void> {
    const next = [...files]
    for (const file of list) {
      if (next.length >= 4 || file.size > ATTACHMENT_LIMIT)
        throw new Error('Choose up to four files, 3 MB total including encoding.')
      if (['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(new Error('Could not read image'))
          reader.readAsDataURL(file)
        })
        next.push({ type: 'image', data, name: file.name })
      } else {
        const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
        if (data.includes('\0') || data.length > 64000)
          throw new Error('Use small text files or a PNG, JPEG or WebP image.')
        next.push({ type: 'text', data, name: file.name })
      }
    }
    if (new Blob(next.map((f) => f.data)).size > ATTACHMENT_LIMIT)
      throw new Error('Attachments exceed 3 MB after encoding.')
    change(next)
    error('')
  }
  return (
    <>
      <input
        hidden
        ref={ref}
        type="file"
        multiple
        onChange={(e) => {
          void read(Array.from(e.target.files ?? [])).catch((err) => error(String(err)))
          e.target.value = ''
        }}
      />
      <button
        aria-label="Attach files"
        className="h-9 w-6 shrink-0 text-xl text-zinc-400 hover:text-white"
        onClick={() => ref.current?.click()}
      >
        +
      </button>
    </>
  )
}
