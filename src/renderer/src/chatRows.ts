import type { ChatMessage, Job } from '../../shared/chat'

export interface CallGroup {
  role: 'calls'
  turn: string
  sources: string[]
  count: number
  tools: { message: ChatMessage; count: number }[]
}

type ChatRow = ChatMessage | CallGroup | { role: 'worker'; job: Job; text: string }

export function chatRows(messages: ChatMessage[], jobs: Job[] = []): ChatRow[] {
  const rows: ChatRow[] = []
  const turns = new Map<string, CallGroup>()
  const unplaced = new Map(jobs.map((job) => [job.agentId, job]))
  for (const message of messages) {
    // Keep a single live card at the first retained launch, handoff or send.
    // If it has scrolled out of saved history, the sidebar still has the worker.
    if (message.role === 'notice' && message.agentId && message.workerEvent) {
      const job = unplaced.get(message.agentId)
      if (job && job.workspaceId === message.workspaceId) {
        rows.push({ role: 'worker', job, text: message.text })
        unplaced.delete(job.agentId)
        continue
      }
    }
    if (!message.toolTurn) {
      rows.push(message)
      continue
    }
    const server = message.toolSource || 'vide'
    const source = server[0].toUpperCase() + server.slice(1)
    let group = turns.get(message.toolTurn)
    if (!group) {
      group = { role: 'calls', turn: message.toolTurn, sources: [], count: 0, tools: [] }
      rows.push(group)
      turns.set(message.toolTurn, group)
    }
    if (!group.sources.includes(source)) group.sources.push(source)
    group.count++
    const last = group.tools.at(-1)
    if (message.toolSource && last?.message.text === message.text) last.count++
    else group.tools.push({ message, count: 1 })
  }
  return rows
}
