import type { ChatMessage, Job } from '../../shared/chat'

export interface CallGroup {
  role: 'calls'
  turn?: string
  sources: string[]
  count: number
  tools: { message: ChatMessage; count: number }[]
}

type ChatRow = ChatMessage | CallGroup | { role: 'worker'; job: Job; text: string }

// Older chats have the same IDs but no event marker. A proposed follow-up
// also has both IDs, so only match notices confirming a completed action.
function workerNotice(message: ChatMessage): boolean {
  return !!message.workerEvent || message.text.endsWith(' started') ||
    message.text.startsWith('Sent to ') || / · Continued in (chat|terminal)$/.test(message.text)
}

export function chatRows(messages: ChatMessage[], jobs: Job[] = []): ChatRow[] {
  const rows: ChatRow[] = []
  const turns = new Map<string, CallGroup>()
  const unplaced = new Map(jobs.map((job) => [job.agentId, job]))
  for (const message of messages) {
    // Keep a single live card at the first retained launch, handoff or send.
    // If it has scrolled out of saved history, the sidebar still has the worker.
    if (message.role === 'notice' && message.agentId && workerNotice(message)) {
      const job = unplaced.get(message.agentId)
      if (job && job.workspaceId === message.workspaceId) {
        rows.push({ role: 'worker', job, text: message.text })
        unplaced.delete(job.agentId)
        continue
      }
    }
    const plain = message.role === 'notice' && !message.workspaceId && !message.agentId &&
      message.retry === undefined && message.detail === undefined && !message.patches
    // Older versions saved startup diagnostics as transcript notices.
    if (plain && /^(?!Approved · |Declined · |Codex · )[\w.-]+ · (?:MCP connection failed|Sign in again through Codex)$/.test(message.text)) continue
    // Older chats have no turn IDs. Recognize their inspection notices
    // and combine adjacent activity, leaving decisions and errors visible.
    const mcp = plain && /^(?!Approved · |Declined · |Codex · )([\w.-]+) · ([\w.\/-]+)$/.exec(message.text)
    const inspection = message.role === 'notice' && message.retry === undefined && (
      (message.text === 'Checked workspaces' && message.detail !== undefined) ||
      (message.text.startsWith('Inspected ') && message.patches) ||
      /^(Read conversation|Read terminal) in /.test(message.text)
    )
    if (!message.toolTurn && !mcp && !inspection) {
      rows.push(message)
      continue
    }
    const server = mcp ? mcp[1] : 'vide'
    const source = server[0].toUpperCase() + server.slice(1)
    const previous = rows.at(-1)
    let group = message.toolTurn ? turns.get(message.toolTurn)
      : previous?.role === 'calls' && !previous.turn ? previous : undefined
    if (!group) {
      group = { role: 'calls', turn: message.toolTurn, sources: [], count: 0, tools: [] }
      rows.push(group)
      if (message.toolTurn) turns.set(message.toolTurn, group)
    }
    if (!group.sources.includes(source)) group.sources.push(source)
    group.count++
    const last = group.tools.at(-1)
    if (mcp && last?.message.text === message.text) last.count++
    else group.tools.push({ message, count: 1 })
  }
  return rows
}
