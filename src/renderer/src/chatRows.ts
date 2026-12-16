import type { ChatMessage, Job } from '../../shared/chat'

export interface CallGroup {
  role: 'calls'
  server: string
  count: number
  tools: { name: string; count: number }[]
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
    const call = plain && /^(?!Approved · |Declined · |Codex · )([\w.-]+) · ([\w.\/-]+)$/.exec(message.text)
    if (!call) {
      rows.push(message)
      continue
    }
    const [, server, name] = call
    const previous = rows.at(-1)
    if (previous?.role === 'calls' && previous.server === server) {
      previous.count++
      const last = previous.tools.at(-1)
      if (last?.name === name) last.count++
      else previous.tools.push({ name, count: 1 })
    } else rows.push({ role: 'calls', server, count: 1, tools: [{ name, count: 1 }] })
  }
  return rows
}
