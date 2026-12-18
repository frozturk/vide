import { acceptsPrompt } from './agentCommands'
import type { ChatMessage, Job, McpIssue } from '../shared/chat'
import type {
  AgentKind,
  PersistedState,
  SessionAgent,
  TaskReference,
  Workspace,
  WorkspaceCreateRequest
} from '../shared/types'
import { comparisonLabel } from '../shared/diff'
import { checkoutStatus, getDiff, originRepository } from './git'
import { matchReference, parseReferences } from './taskReferences'
import type { ScriptChat } from './lifecycle'
import type { ChatReads, HistoryBatch } from './chatReads'

const referenceSchema = {
  type: 'array',
  description:
    'External tasks from the user or MCP. Use the canonical issue or PR URL and a qualified ID such as ENG-142 or org/repo#42. Use [] for unrelated requests.',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['provider', 'id', 'url', 'title'],
    properties: {
      provider: { type: 'string' },
      id: { type: 'string' },
      url: { type: 'string' },
      title: { type: 'string' },
      type: { type: 'string', enum: ['issue', 'pr', 'other'] }
    }
  }
}

function tool(name: string, description: string, fields: string[]) {
  const properties: Record<string, object> = Object.fromEntries(fields.map((key) => [key, { type: 'string' }]))
  if (name === 'vide_list' || name === 'vide_start' || name === 'vide_link') properties.references = referenceSchema
  if (name === 'vide_link') properties.action = { type: 'string', enum: ['link', 'unlink'] }
  if (name === 'vide_read' || name === 'vide_terminal') {
    properties.limit = { type: 'integer', minimum: 1, maximum: name === 'vide_read' ? 50 : 240 }
    properties.before = {
      type: 'string',
      description: 'For older content use nextBefore from the previous page for this agent in this turn.'
    }
  }
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required: fields, additionalProperties: false }
  }
}

export const tools = [
  tool(
    'vide_list',
    'List scoped projects with origin repository, workspaces, local Git status, saved tasks and agents. Pass up to 50 references to match external issues or PRs against local work.',
    []
  ),
  tool(
    'vide_read',
    'Read recorded Codex or Claude Code messages and tool activity for one agent. Newest page first, chronological within pages. Defaults to 16 events.',
    ['agentId']
  ),
  tool(
    'vide_terminal',
    'Read the live terminal screen and recent scrollback for one terminal agent as plain text. Defaults to the last 80 rows. No input is sent.',
    ['agentId']
  ),
  tool(
    'vide_link',
    'Link or unlink issues or PRs on an existing workspace. For unlink, copy saved references from vide_list. Only changes local metadata. Up to 8 links per workspace.',
    ['workspaceId', 'action', 'references']
  ),
  tool(
    'vide_diff',
    'Inspect changes since worktree creation, falling back to the merge base or uncommitted changes. Main shows uncommitted changes. Returns limited patch excerpts.',
    ['workspaceId']
  ),
  tool(
    'vide_start',
    'Create a new Git worktree and launch a coding worker with the supplied prompt. kindId is codex or claude. Use a short slug for name. Vide sends up to 8 reference URLs to the worker and saves the references with the workspace.',
    ['projectId', 'name', 'kindId', 'prompt']
  ),
  tool('vide_send', 'Send a follow-up message to an idle coding agent. Never use to approve terminal prompts.', [
    'agentId',
    'prompt'
  ])
]

interface TransferPreview {
  threadId: string
  task?: string
  reply?: string
}
type CommitTransfer = (preview: TransferPreview, commitInventory: (handoffId: string) => void) => void

export interface Workers {
  readTarget(agent: SessionAgent): { native: boolean; threadId?: string; reply?: string }
  history(agent: SessionAgent, threadId: string, cursor: string | undefined, signal: AbortSignal): Promise<HistoryBatch>
  terminal(agent: SessionAgent, signal: AbortSignal): Promise<{ lines: string[]; clipped: boolean }>
  transfer?(agent: SessionAgent, scope: string, commit: CommitTransfer, threadId?: string): Promise<void>
  state(): Promise<PersistedState>
  saveReferences(workspace: Workspace, references: TaskReference[]): void
  kinds(): AgentKind[]
  describe(agent: SessionAgent): {
    state: string
    runStatus?: Job['status']
    activity?: string | null
    reply?: string
    replyAt?: number
    external?: boolean
    task?: string
  }
  send(agent: SessionAgent, prompt: string): Promise<void>
  start(
    req: WorkspaceCreateRequest,
    prompt: string,
    owner?: string,
    chat?: ScriptChat
  ): Promise<{ workspace: Workspace; agent?: SessionAgent; launchError?: string }>
}

interface Context {
  reads: ChatReads
  mcpIssues?: McpIssue[]
  scriptChat: ScriptChat
  scope: string
  workers: Workers
  notice(message: Omit<ChatMessage, 'role'>): void
  signal: AbortSignal
}

function referenceDetails(refs: TaskReference[]): string {
  return refs.map((r) => [r.provider, r.type, r.id, r.title].filter(Boolean).join(' · ') + '\n' + r.url).join('\n')
}

// Bound Git subprocesses even when All projects contains many worktrees.
async function inspect<T, R>(items: T[], read: (item: T) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  const results: R[] = []
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (next < items.length) {
        signal.throwIfAborted()
        const i = next++
        results[i] = await read(items[i])
      }
    })
  )
  return results
}

export async function callTool(ctx: Context, tool: string, args: unknown): Promise<unknown> {
  const { scope, workers, signal } = ctx
  const state = await workers.state()
  signal.throwIfAborted()
  const projects = state.projects.filter((p) => scope === 'all' || p.id === scope)
  const workspaces = state.workspaces.filter((w) => projects.some((p) => p.id === w.projectId))
  const kinds = workers
    .kinds()
    .filter(acceptsPrompt)
    .map((k) => k.id)
  const field = (key: string): string => {
    const value = (args as Record<string, unknown> | null)?.[key]
    if (typeof value !== 'string' || !value.trim() || value.length > 8000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(value))
      throw new Error(`Invalid ${key}`)
    return value.trim()
  }
  const sources = (args as { references?: unknown } | null)?.references
  switch (tool) {
    case 'vide_read':
    case 'vide_terminal': {
      const id = field('agentId')
      const agent = state.agents.find((a) => a.id === id)
      const workspace = workspaces.find((w) => w.id === agent?.workspaceId)
      if (!agent || !workspace || agent.cwd !== workspace.path) throw new Error('Agent unavailable in this chat')
      const page = await ctx.reads.page(tool, agent, args, workers, signal)
      const latest = await workers.state()
      const current = latest.agents.find((a) => a.id === id)
      signal.throwIfAborted()
      if (
        current?.workspaceId !== workspace.id ||
        current.cwd !== agent.cwd ||
        current.kindId !== agent.kindId ||
        !latest.workspaces.some(
          (w) => w.id === workspace.id && w.projectId === workspace.projectId && w.path === workspace.path
        )
      ) {
        throw new Error('Agent changed during read')
      }
      ctx.notice({ text: (tool === 'vide_read' ? 'Read conversation in ' : 'Read terminal in ') + workspace.name })
      return page
    }
    case 'vide_list': {
      const queries = parseReferences(sources, 50)
      const repositories = await inspect(projects, (p) => originRepository(p.rootPath), signal)
      const statuses = await inspect(workspaces, (w) => checkoutStatus(w.path), signal)
      signal.throwIfAborted()
      const inventory = workspaces.map((w, index) => {
        const agents = state.agents
          .filter((a) => a.workspaceId === w.id)
          .map((a) => {
            const info = workers.describe(a)
            const limit = info.external ? 280 : 350
            return {
              id: a.id,
              kindId: a.kindId,
              title: a.title,
              ...info,
              reply: info.reply?.slice(0, limit),
              replyTruncated: (info.reply?.length ?? 0) > limit || undefined,
              link: info.external ? undefined : '#agent/' + a.id
            }
          })
        const git = statuses[index]
        const branch = git ? (git.branch ?? undefined) : w.branch
        const assignments = agents.flatMap((agent) => [agent.task ?? '', agent.title ?? ''])
        const matches = queries.flatMap((ref) => {
          const match = matchReference(ref, { ...w, branch, assignments })
          return match ? [{ id: ref.id, url: ref.url, match }] : []
        })
        return {
          id: w.id,
          projectId: w.projectId,
          name: w.name,
          branch,
          git,
          kind: w.kind,
          agents,
          references: w.references ?? [],
          matches,
          workspaceLink: '#workspace/' + w.id,
          diffLink: '#diff/' + w.id
        }
      })
      ctx.notice({
        text: 'Checked workspaces',
        detail:
          inventory
            .map((w) => {
              const tasks = w.references.map((r) => r.id).join(', ')
              return [w.name, w.branch, tasks, w.agents.map((a) => a.kindId + ' ' + a.state).join(', ') || 'No agents']
                .filter(Boolean)
                .join(' · ')
            })
            .join('\n') || 'No workspaces'
      })
      return {
        kinds,
        projects: projects.map(({ id, name }, i) => ({ id, name, repository: repositories[i] })),
        workspaces: inventory,
        localDayStart: new Date().setHours(0, 0, 0, 0),
        mcpIssues: ctx.mcpIssues
      }
    }
    case 'vide_link': {
      const workspace = workspaces.find((w) => w.id === field('workspaceId'))
      if (!workspace) throw new Error('Workspace unavailable in this chat')
      const project = projects.find((p) => p.id === workspace.projectId)!
      const action = field('action')
      const requested = parseReferences(sources)
      if (!requested.length || (action !== 'link' && action !== 'unlink'))
        throw new Error('Choose references to link or unlink')
      const saved = workspace.references ?? []
      const linking = action === 'link'
      const changes = linking
        ? requested.filter((r) => !saved.some((s) => s.url === r.url))
        : saved.filter((s) => requested.some((r) => r.url === s.url))
      const result = { workspaceId: workspace.id, workspaceLink: '#workspace/' + workspace.id }
      if (!changes.length) return { ...result, changed: false, references: saved }
      const references = linking ? [...saved, ...changes] : saved.filter((s) => !changes.includes(s))
      if (references.length > 8)
        throw new Error('A workspace can have up to 8 links. Unlink an existing reference first.')
      const others = linking
        ? workspaces.filter(
            (w) =>
              w.projectId === project.id &&
              w.id !== workspace.id &&
              changes.some((r) => matchReference(r, w) === 'linked')
          )
        : []
      const warning = others.length ? 'Also linked to ' + others.map((w) => w.name).join(', ') + '.\n\n' : ''
      signal.throwIfAborted()
      workers.saveReferences(workspace, references)
      ctx.notice({
        text: `${linking ? 'Linked' : 'Unlinked'} ${changes.map((r) => r.id).join(', ')} · ${workspace.name}`,
        detail: warning + referenceDetails(changes),
        workspaceId: workspace.id
      })
      return { ...result, changed: true, references }
    }
    case 'vide_diff': {
      const workspace = workspaces.find((w) => w.id === field('workspaceId'))
      if (!workspace) throw new Error('Workspace unavailable in this chat')
      const diff = await getDiff(workspace.path, undefined, false, workspace.kind === 'worktree', workspace.baseSha)
      signal.throwIfAborted()
      if (diff.kind !== 'ok') return diff
      // Skip .env files when collecting patch excerpts.
      const files = diff.files.filter((f) => !/(^|\/)\.env[^/]*$/.test(f.path))
      const excerpts = files
        .slice(0, 20)
        .map((f) => ({ path: f.path, status: f.status, patch: f.hunks.slice(0, 1600) }))
      ctx.notice({
        text: `Inspected ${workspace.name} · ${diff.files.length} changed files · ${comparisonLabel(diff)}`,
        workspaceId: workspace.id,
        patches: excerpts.slice(0, 4)
      })
      return {
        basis: diff.basis,
        base: diff.base,
        changed: diff.files.length,
        omitted: diff.truncated + diff.files.length - excerpts.length,
        excerpts
      }
    }
    case 'vide_start': {
      const project = projects.find((p) => p.id === field('projectId'))
      const kindId = field('kindId')
      const name = field('name')
      const prompt = field('prompt')
      if (!project || !kinds.includes(kindId) || !/^[\w-]{1,40}$/.test(name))
        throw new Error('Choose an available project, default agent and simple workspace name')
      const references = parseReferences(sources)
      const linked = workspaces.filter(
        (w) => w.projectId === project.id && references.some((r) => matchReference(r, w) === 'linked')
      )
      const inline = new Set(prompt.split(/[\s()<>]+/))
      const links = sources ? references.map((r) => r.url).filter((url) => !inline.has(url)) : []
      const task = links.length ? prompt + '\n\n' + links.join('\n') : prompt
      if (task.length > 8000) throw new Error('Worker prompt and links exceed 8000 characters')
      if (linked.length)
        ctx.notice({
          text: 'Already linked to ' + linked.map((w) => w.name).join(', ') + '. This creates another workspace.',
          detail: referenceDetails(references)
        })
      signal.throwIfAborted()
      const result = await workers.start(
        { projectId: project.id, kindId, name, ...(references.length ? { references } : {}) },
        task,
        undefined,
        ctx.scriptChat
      )
      const { workspace, agent, launchError } = result
      ctx.notice({
        text: `${project.name} / ${workspace.name} · ${agent ? kindId + ' started' : 'Launch failed'}`,
        workspaceId: workspace.id,
        agentId: agent?.id,
        workerEvent: agent ? 'started' : undefined
      })
      return {
        workspaceId: workspace.id,
        branch: workspace.branch,
        agentId: agent?.id,
        launchError,
        workspaceLink: '#workspace/' + workspace.id,
        diffLink: '#diff/' + workspace.id,
        references: workspace.references
      }
    }
    case 'vide_send': {
      const agent = state.agents.find((a) => a.id === field('agentId'))
      const workspace = workspaces.find((w) => w.id === agent?.workspaceId)
      if (!agent || !workspace || !kinds.includes(agent.kindId)) throw new Error('Agent unavailable in this chat')
      const prompt = field('prompt')
      if (/^[!\/]/.test(prompt)) throw new Error('Only plain text follow-ups are supported')
      const status = workers.describe(agent)
      if (status.external) throw new Error('Ask the user to continue in the original chat')
      if (status.state !== 'idle') throw new Error('Agent is not idle. Ask the user to open its terminal.')
      const current = (await workers.state()).agents.find((a) => a.id === agent.id && a.workspaceId === workspace.id)
      signal.throwIfAborted()
      if (
        !current ||
        current.kindId !== agent.kindId ||
        !workers.kinds().some((k) => k.id === current.kindId && acceptsPrompt(k))
      )
        throw new Error('Agent changed')
      await workers.send(current, prompt)
      ctx.notice({
        text: `Sent to ${workspace.name}`,
        workspaceId: workspace.id,
        agentId: agent.id,
        workerEvent: 'sent'
      })
      return { sent: true }
    }
    default:
      throw new Error('Unknown Vide tool')
  }
}
