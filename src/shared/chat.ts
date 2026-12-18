export interface ChatMessage {
  role: 'user' | 'assistant' | 'notice'
  text: string
  workspaceId?: string
  agentId?: string
  toolTurn?: string
  workerEvent?: 'started' | 'sent' | 'switched'
  attachments?: string[]
  detail?: string
  patches?: { path: string; patch: string }[]
  retry?: boolean
}

export interface ChatApproval {
  id: string
  title: string
  script?: 'approve' | 'retry' | 'running'
  command?: string
  question?: ChatQuestion
  agentId?: string
  text: string
}

// Require a script-specific action so older clients cannot approve a script
// using the generic approval button without displaying the command.
export function scriptDecision(script: ChatApproval['script'], value: unknown): boolean {
  return value === false || (script === 'approve' && (value === 'run' || value === 'trust')) ||
    (script === 'retry' && value === 'retry')
}

export interface McpIssue {
  server: string
  reason: 'sign-in' | 'unavailable'
}

export interface ChatSnapshot {
  toolsOutdated?: boolean
  mcpIssues?: McpIssue[]
  queue: { id: string; text: string; files: string[]; delivering: boolean }[]
  canSteer: boolean
  scope: string
  messages: ChatMessage[]
  jobs: Job[]
  settings: ChatSettings
  provider: string
  running: boolean
  approvals: ChatApproval[]
}

export interface WorkerTab extends Pick<Job, 'agentId' | 'workspaceId' | 'status' | 'activity' | 'kindId'> {
  scope: string
  title: string
}

export interface WorkerPage {
  events: { kind: string; text: string }[]
  nextBefore?: string
  preview: boolean
}

export interface ChatUpdate {
  workers?: WorkerTab[]
  alert?: 'input' | 'finished' | 'failed'
  scope: string
  running: boolean
  pending: number
  streaming?: ChatMessage
}

export interface Attachment {
  name: string
  type: 'text' | 'image'
  data: string
}

export interface ChatSettings {
  model?: string
  effort?: string
  native?: boolean
  summarize?: boolean
}

export interface ChatModel {
  id: string
  name: string
  efforts: string[]
}

export interface ChatQuestion {
  question: string
  options?: { label: string; description?: string }[]
}

export interface Job {
  resumable?: boolean
  agentId: string
  workspaceId: string
  name: string
  kindId: string
  task: string
  status: 'idle' | 'starting' | 'busy' | 'waiting' | 'finished' | 'failed' | 'stopped' | 'unconfirmed'
  native: boolean
  reply?: string
  activity?: string
}

export const ATTACHMENT_LIMIT = 3_000_000
