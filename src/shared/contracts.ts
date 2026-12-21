import { z } from 'zod'

const text = z.string()
const bool = z.boolean()
const num = z.number()
export const sharedFileName = text
  .min(1)
  .max(255)
  .regex(/^[^/\\\p{Cc}\p{Cf}]+$/u)
  .refine((name) => name !== '.' && name !== '..')
export const browserDownload = z.object({
  id: z.uuid(),
  workspaceId: text,
  tabId: text,
  filename: sharedFileName,
  savePath: text,
  state: z.enum(['progressing', 'completed', 'cancelled', 'interrupted']),
  receivedBytes: num,
  totalBytes: num,
  startedAt: num
})
export const settings = z.object({
  model: text.optional(),
  effort: text.optional(),
  native: bool.optional(),
  summarize: bool.optional()
})
export const attachment = z.object({ name: text, type: z.enum(['image', 'text']), data: text })
export const approval = z.object({
  id: text,
  title: text,
  text,
  script: z.enum(['approve', 'retry', 'running', 'discard']).optional(),
  command: text.optional(),
  agentId: text.optional(),
  question: z
    .object({ question: text, options: z.array(z.object({ label: text, description: text.optional() })).optional() })
    .optional()
})
export const message = z.object({
  role: z.enum(['user', 'assistant', 'notice']),
  text,
  workspaceId: text.optional(),
  agentId: text.optional(),
  toolTurn: text.optional(),
  toolSource: text.optional(),
  workerEvent: z.enum(['started', 'sent', 'switched']).optional(),
  attachments: text.array().optional(),
  detail: text.optional(),
  patches: z.array(z.object({ path: text, patch: text })).optional(),
  retry: bool.optional()
})
export const worker = z.object({
  agentId: text,
  workspaceId: text,
  kindId: text,
  activity: text.optional(),
  status: z.enum(['idle', 'starting', 'busy', 'waiting', 'finished', 'failed', 'stopped', 'unconfirmed'])
})
export const tab = worker.extend({ scope: text, title: text })
export const snapshot = z.object({
  scope: text,
  settings,
  provider: text,
  running: bool,
  canSteer: bool,
  messages: message.array(),
  approvals: approval.array(),
  jobs: worker
    .extend({ resumable: bool.optional(), name: text, task: text, native: bool, reply: text.optional() })
    .array(),
  queue: z.array(z.object({ id: text, text, files: text.array(), delivering: bool })),
  mcpIssues: z.array(z.object({ server: text, reason: z.enum(['sign-in', 'unavailable']) })).optional()
})
export const update = z.object({
  activity: z.object({ agentId: text, label: text }).optional(),
  scope: text,
  running: bool,
  pending: num,
  streaming: message.optional(),
  workers: tab.array().optional(),
  alert: z.enum(['input', 'finished', 'failed']).optional()
})
export const config = z.object({
  agentKinds: z
    .array(z.object({ id: text.trim().min(1, 'Enter a provider ID'), name: text, command: text, color: text }))
    .refine((kinds) => new Set(kinds.map((k) => k.id)).size === kinds.length, 'Provider IDs must be unique'),
  shell: text.optional(),
  relayUrl: text.optional(),
  hideClaudeInputBox: bool.optional()
})
export const reference = z.object({
  provider: text,
  type: z.enum(['issue', 'pr', 'other']).optional(),
  id: text,
  url: text,
  title: text
})
const required = text.min(1)
export const project = z.object({ id: required, name: required, rootPath: required, createdAt: num })
export const workspace = z.object({
  id: required,
  projectId: required,
  name: required,
  setupFailed: bool.optional(),
  references: reference.array().optional(),
  kind: z.enum(['main', 'worktree']),
  path: required,
  branch: text.optional(),
  baseSha: text.optional(),
  createdAt: num
})
const session = z.object({
  id: required,
  workspaceId: required,
  kindId: required,
  cwd: required,
  title: text.optional(),
  createdAt: num.optional()
})
export const agent = session.extend({
  title: text,
  createdAt: num,
  projectRoot: text,
  resumeFailed: bool.optional()
})
export const launched = z.object({ workspace, agent: agent.optional(), launchError: text.optional() })
export const state = z
  .object({
    version: z.literal(2),
    projects: project.array(),
    workspaces: workspace.array(),
    agents: session.array()
  })
  .refine(({ projects, workspaces, agents }) => {
    const projectIds = new Set(projects.map((p) => p.id))
    const workspaceIds = new Set(workspaces.map((w) => w.id))
    return (
      projectIds.size === projects.length &&
      workspaceIds.size === workspaces.length &&
      new Set(agents.map((a) => a.id)).size === agents.length &&
      workspaces.every((w) => projectIds.has(w.projectId)) &&
      agents.every((a) => workspaceIds.has(a.workspaceId))
    )
  }, 'Duplicate IDs or missing workspace references')
// A worker can move between Chat and a terminal without changing its ID.
// Renderers need both lists from the same main-process turn.
export const inventory = state.safeExtend({ workerTabs: tab.array() })
// Startup uses these IDs to decide which running terminals to keep.
export const terminalId = z.guid()
export const persistedState = state
  .safeExtend({
    agents: session.extend({ id: terminalId }).array(),
    lastHandoffs: z.record(text, z.uuid()).optional()
  })
  .refine(({ projects, workspaces }) => {
    const mains = workspaces.filter((w) => w.kind === 'main')
    return mains.length === projects.length && new Set(mains.map((w) => w.projectId)).size === projects.length
  }, 'Each project must have exactly one Main workspace')
export const recent = z.array(z.object({ path: text, lastUsed: num }))
export const diff = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('no-repo') }),
  z.object({ kind: z.literal('error'), message: text }),
  z.object({
    kind: z.literal('ok'),
    basis: z.enum(['commit', 'starting-commit', 'merge-base', 'working-tree-only', 'head']),
    base: text,
    truncated: num,
    files: z.array(
      z.object({
        path: text,
        status: z.enum(['modified', 'added', 'deleted', 'renamed', 'untracked']),
        hunks: text
      })
    )
  })
])
export const summary = z.object({
  branch: text.nullable(),
  dirty: bool,
  ahead: num,
  behind: num,
  modified: num,
  staged: num,
  untracked: num
})
export const server = z.object({
  pid: num,
  command: text,
  args: text,
  cwd: text.nullable(),
  startedAt: num.nullable(),
  ports: z.array(z.object({ host: text, port: num }))
})
export const status = z.enum(['busy', 'idle', 'waiting', 'disconnected', 'exited'])
export const overview = z.object({
  projects: z.array(z.object({ id: text, name: text })),
  workspaces: z.array(
    z.object({
      id: text,
      projectId: text,
      name: text,
      workers: z.array(z.object({ agentId: required, scope: required }))
    })
  ),
  agents: z.array(z.object({ id: text, workspaceId: text, title: text, status: status.optional() })),
  pending: z.record(text, z.int())
})
export const destination = z.object({
  machine: z.string(),
  workspace: z.string().optional(),
  agent: z.string().optional(),
  worker: z.string().optional(),
  chat: z.string().optional(),
  sidebar: z
    .object({ panelPinned: z.boolean(), panelWidth: z.number(), expandedMachines: z.string().array() })
    .optional()
})
