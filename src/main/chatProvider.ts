import type { ChatModel, ChatQuestion, ChatSettings, Attachment, McpIssue } from '../shared/chat'

export interface ChatProvider {
  name: string
  run(turn: ChatTurn): Promise<void>
  models(): Promise<ChatModel[]>
}

export interface ChatTurn {
  onSteerReady?: (steer: (text: string, files: Attachment[]) => Promise<boolean>) => void
  cwd: string
  settings?: ChatSettings
  attachments?: Attachment[]
  worker?: boolean
  mcp?: boolean
  mcpActivity?: (server: string, tool: string) => void
  mcpStatus?: (server: string, issue?: McpIssue['reason']) => void
  ask?: (question: ChatQuestion, cancel: AbortSignal) => Promise<string>
  approve?: (title: string, text: string, cancel: AbortSignal) => Promise<boolean>
  activity?: (label: string) => void
  threadId?: string
  prompt: string
  instructions: string
  tools: { name: string; description: string; inputSchema: object }[]
  signal: AbortSignal
  started: (threadId: string) => void
  message: (id: string, text: string, delta: boolean) => void
  call: (tool: string, args: unknown) => Promise<unknown>
}
