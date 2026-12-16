import type { ChatMessage } from '../../shared/chat'

export interface CallGroup {
  role: 'calls'
  server: string
  count: number
  tools: { name: string; count: number }[]
}

// MCP activity is saved as a plain "server · tool" notice. Group only in
// the transcript so existing conversations and streaming updates work alike.
export function chatRows(messages: ChatMessage[]): (ChatMessage | CallGroup)[] {
  const rows: (ChatMessage | CallGroup)[] = []
  for (const message of messages) {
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
