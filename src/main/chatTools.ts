import { resolve } from 'path'
import type { ChatMessage } from '../shared/chat'
import type { AgentKind, PersistedState, SessionAgent, Workspace, WorkspaceCreateRequest } from '../shared/types'
import { checkoutBranches, getDiff } from './git'
import { matchReference, parseReferences, startReferences } from './taskReferences'

const referenceSchema = {
  type: 'array',
  description: 'External tasks from the user or MCP. Use the canonical issue or PR URL and a qualified ID such as ENG-142 or org/repo#42. Use [] for unrelated requests.',
  items: {
    type: 'object', additionalProperties: false, required: ['provider', 'id', 'url', 'title'],
    properties: { provider: { type: 'string' }, id: { type: 'string' }, url: { type: 'string' }, title: { type: 'string' } }
  }
}

function tool(name: string, description: string, fields: string[]) {
  const properties: Record<string, object> = Object.fromEntries(fields.map((key) => [key, { type: 'string' }]))
  if (name === 'vide_list' || name === 'vide_start') properties.references = referenceSchema
  return { name, description, inputSchema: { type: 'object', properties, required: fields, additionalProperties: false } }
}

export const tools = [
  tool('vide_list', 'List scoped workspaces, branches, links, saved tasks and agent status. Pass up to 50 references to match external issues or PRs against local work.', []),
  tool('vide_diff', 'Inspect changes since worktree creation, or uncommitted changes on Main. Returns limited patch excerpts.', ['workspaceId']),
  tool('vide_start', 'Propose a new worktree and coding task. kindId is codex or claude. Use a short slug for name. Include up to 8 source references to save with this workspace.', ['projectId', 'name', 'kindId', 'prompt']),
  tool('vide_send', 'Propose a follow-up message for an idle coding agent. Never use to approve terminal prompts.', ['agentId', 'prompt'])
]

export interface Workers {
  transfer?(agent: SessionAgent, scope: string, threadId?: string): Promise<{ threadId: string; task?: string; reply?: string }>
  state(): Promise<PersistedState>
  kinds(): AgentKind[]
  describe(agent: SessionAgent): { state: string; activity?: string | null; reply?: string; replyAt?: number; external?: boolean; task?: string }
  send(agent: SessionAgent, prompt: string): Promise<void>
  start(req: WorkspaceCreateRequest, prompt: string, owner?: string): Promise<{ workspace: Workspace; agent?: SessionAgent; launchError?: string }>
}

export function acceptsPrompt(kind: AgentKind): boolean {
  const command = kind.command.replace('{prompt}', '').trim()
  return (kind.id === 'codex' && command === 'codex --no-daemon') || (kind.id === 'claude' && command === 'claude')
}

interface Context {
  native?: boolean
  scope: string
  workers: Workers
  approve(title: string, prompt: string): Promise<void>
  notice(message: Omit<ChatMessage, 'role'>): void
  signal: AbortSignal
}

export async function callTool(ctx: Context, tool: string, args: unknown): Promise<unknown> {
  const { scope, workers, signal } = ctx
  const state = await workers.state()
  signal.throwIfAborted()
  const projects = state.projects.filter((p) => scope === 'all' || p.id === scope)
  const workspaces = state.workspaces.filter((w) => projects.some((p) => p.id === w.projectId))
  const kinds = workers.kinds().filter(acceptsPrompt).map((k) => k.id)
  const field = (key: string): string => {
    const value = (args as Record<string, unknown> | null)?.[key]
    if (typeof value !== 'string' || !value.trim() || value.length > 8000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) throw new Error(`Invalid ${key}`)
    return value.trim()
  }
  const sources = (args as { references?: unknown } | null)?.references
  switch (tool) {
    case 'vide_list': {
      const queries = parseReferences(sources, 50)
      const branches = new Map<string, Map<string, string>>()
      await Promise.all(projects.map(async (p) => {
        const checkouts = await checkoutBranches(p.rootPath).catch(() => undefined)
        if (checkouts) branches.set(p.id, checkouts)
      }))
      signal.throwIfAborted()
      const inventory = workspaces.map((w) => {
        const agents = state.agents.filter((a) => a.workspaceId === w.id).map((a) => {
          const info = workers.describe(a)
          return {
            id: a.id, kindId: a.kindId, title: a.title, ...info, reply: info.reply?.slice(0, 350),
            link: info.external ? undefined : '#agent/' + a.id
          }
        })
        const branch = branches.get(w.projectId)?.get(resolve(w.path)) ?? w.branch
        const assignments = agents.flatMap((agent) => [agent.task ?? '', agent.title ?? ''])
        const matches = queries.flatMap((ref) => {
          const match = matchReference(ref, { ...w, branch, assignments })
          return match ? [{ id: ref.id, url: ref.url, match }] : []
        })
        return {
          id: w.id, projectId: w.projectId, name: w.name, branch, kind: w.kind, agents,
          references: w.references ?? [], matches, workspaceLink: '#workspace/' + w.id, diffLink: '#diff/' + w.id
        }
      })
      ctx.notice({ text: 'Checked workspaces', detail: inventory.map((w) => {
        const tasks = w.references.map((r) => r.id).join(', ')
        return [w.name, w.branch, tasks, w.agents.map((a) => a.kindId + ' ' + a.state).join(', ') || 'No agents'].filter(Boolean).join(' · ')
      }).join('\n') || 'No workspaces' })
      return { kinds, projects: projects.map(({ id, name }) => ({ id, name })), workspaces: inventory }
    }
    case 'vide_diff': {
      const workspace = workspaces.find((w) => w.id === field('workspaceId'))
      if (!workspace) throw new Error('Workspace unavailable in this chat')
      const diff = await getDiff(workspace.path, undefined, false, !!workspace.baseSha, workspace.baseSha)
      signal.throwIfAborted()
      if (diff.kind !== 'ok') return diff
      // Skip .env files when collecting patch excerpts.
      const files = diff.files.filter((f) => !/(^|\/)\.env[^/]*$/.test(f.path))
      const excerpts = files.slice(0, 20).map((f) => ({ path: f.path, status: f.status, patch: f.hunks.slice(0, 1600) }))
      ctx.notice({ text: `Inspected ${workspace.name} · ${diff.files.length} changed files`, workspaceId: workspace.id, patches: excerpts.slice(0, 4) })
      return { changed: diff.files.length, omitted: diff.truncated + diff.files.length - excerpts.length, excerpts }
    }
    case 'vide_start': {
      const project = projects.find((p) => p.id === field('projectId'))
      const kindId = field('kindId')
      const name = field('name')
      const prompt = field('prompt')
      if (!project || !kinds.includes(kindId) || !/^[\w-]{1,40}$/.test(name)) throw new Error('Choose an available project, default agent and simple workspace name')
      const references = startReferences(sources, prompt)
      const linked = workspaces.filter((w) => w.projectId === project.id && references.some((r) => matchReference(r, w) === 'linked'))
      const warning = linked.length ? 'Already linked to ' + linked.map((w) => w.name).join(', ') + '. This creates another workspace.\n\n' : ''
      const links = references.map((r) => r.provider + ' · ' + r.id + ' · ' + r.title + '\n' + r.url)
      const details = warning + prompt + (sources && links.length ? '\n\nSave with workspace\n' + links.join('\n') : '')
      await ctx.approve(`Start ${kindId} in ${project.name} / ${name} (new worktree, ${ctx.native && kindId === 'codex' ? 'chat worker' : 'terminal'})`, details)
      signal.throwIfAborted()
      const result = await workers.start({ projectId: project.id, kindId, name, ...(references.length ? { references } : {}) }, prompt)
      const { workspace, agent, launchError } = result
      ctx.notice({ text: `${project.name} / ${workspace.name} · ${agent ? kindId + ' started' : 'Launch failed'}`, workspaceId: workspace.id, agentId: agent?.id })
      return { workspaceId: workspace.id, branch: workspace.branch, agentId: agent?.id, launchError,
        workspaceLink: '#workspace/' + workspace.id, diffLink: '#diff/' + workspace.id, references: workspace.references }
    }
    case 'vide_send': {
      const agent = state.agents.find((a) => a.id === field('agentId'))
      const workspace = workspaces.find((w) => w.id === agent?.workspaceId)
      if (!agent || !workspace || !kinds.includes(agent.kindId)) throw new Error('Agent unavailable in this chat')
      const project = projects.find((p) => p.id === workspace.projectId)!
      const prompt = field('prompt')
      if (/^[!\/]/.test(prompt)) throw new Error('Only plain text follow-ups are supported')
      ctx.notice({ text: `${project.name} / ${workspace.name} · ${agent.kindId}`, workspaceId: workspace.id, agentId: agent.id })
      const status = workers.describe(agent)
      if (status.external) throw new Error('Ask the user to continue in the original chat')
      if (status.state !== 'idle') throw new Error('Agent is not idle. Ask the user to open its terminal.')
      await ctx.approve(`Message ${agent.kindId} in ${project.name} / ${workspace.name} (${agent.id.slice(0, 6)})`, prompt)
      const current = (await workers.state()).agents.find((a) => a.id === agent.id && a.workspaceId === workspace.id)
      signal.throwIfAborted()
      if (!current || current.kindId !== agent.kindId || !workers.kinds().some((k) => k.id === current.kindId && acceptsPrompt(k))) throw new Error('Agent changed')
      await workers.send(current, prompt)
      ctx.notice({ text: `Sent to ${workspace.name}`, workspaceId: workspace.id, agentId: agent.id })
      return { sent: true }
    }
    default:
      throw new Error('Unknown Vide tool')
  }
}
