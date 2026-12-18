import { randomUUID } from 'crypto'
import type { SessionAgent } from '../shared/types'
import type { Workers } from './chatTools'

export interface HistoryEvent {
  kind: string
  text: string
}

export interface HistoryBatch {
  events: HistoryEvent[]
  cursor?: string
}

interface Pending extends HistoryBatch {
  tool: string
  agentId: string
  workspaceId: string
  threadId?: string
  source: string
  clipped?: boolean
}

const PAGE_CHARS = 24000

// Keep raw provider cursors and pending excerpts inside one coordinator turn.
// Each page uses the current workspace binding, even for cached terminal rows.
export class ChatReads {
  private pending = new Map<string, Pending>()

  async page(
    tool: 'vide_read' | 'vide_terminal',
    agent: SessionAgent,
    args: unknown,
    workers: Workers,
    signal: AbortSignal
  ) {
    const terminal = tool === 'vide_terminal'
    const { before, limit = terminal ? 80 : 16 } = args as { before?: string; limit?: number }
    if (!Number.isInteger(limit) || limit < 1 || limit > (terminal ? 240 : 50)) throw new Error('Invalid read limit')
    const { id: agentId, workspaceId } = agent
    if (!workspaceId) throw new Error('Missing workspace')
    const target = workers.readTarget(agent)
    if (terminal && target.native) throw new Error('Chat workers have no terminal. Use vide_read.')
    if (!terminal && agent.kindId !== 'codex' && agent.kindId !== 'claude')
      throw new Error('Use vide_terminal for this agent.')
    const source = terminal ? 'terminal' : agent.kindId
    const threadId = terminal ? undefined : target.threadId
    const saved = before === undefined ? undefined : this.pending.get(before)
    if (
      before !== undefined &&
      (!saved ||
        saved.tool !== tool ||
        saved.source !== source ||
        saved.agentId !== agentId ||
        saved.workspaceId !== workspaceId ||
        saved.threadId !== threadId)
    )
      throw new Error('Invalid or expired page. Start again without before.')
    if (before) this.pending.delete(before)
    const page: Pending = saved ?? { tool, agentId, workspaceId, threadId, source, events: [] }
    if (!saved && terminal) {
      const snapshot = await workers.terminal(agent, signal)
      page.events = snapshot.lines.map((text) => ({ kind: 'line', text }))
      page.clipped = snapshot.clipped
    } else if (!terminal && !page.events.length) {
      if (threadId) {
        const batch = await workers.history(agent, threadId, page.cursor, signal).catch((error) => {
          if (saved || !target.reply || signal.aborted) throw error
          return undefined
        })
        if (batch) {
          page.events = batch.events
          page.cursor = batch.cursor
        }
      }
      if (!saved && !page.events.length && !page.cursor && target.reply) {
        page.source = 'latest cached reply only'
        page.events = [{ kind: 'assistant', text: target.reply }]
      } else if (!threadId) throw new Error('No recorded conversation yet. For a terminal use vide_terminal.')
    }
    signal.throwIfAborted()
    const current = workers.readTarget(agent)
    if (current.native !== target.native || (!terminal && current.threadId !== threadId))
      throw new Error('Worker changed during read')
    const events: HistoryEvent[] = []
    let remaining = PAGE_CHARS
    while (page.events.length && events.length < limit && remaining > 0) {
      const event = page.events.at(-1)!
      if (event.text.length > remaining) {
        if (events.length) break
        const split = event.text.length - remaining
        events.unshift({ kind: event.kind, text: event.text.slice(split) })
        page.events[page.events.length - 1] = { kind: event.kind, text: event.text.slice(0, split) }
        break
      }
      remaining -= event.text.length
      events.unshift(page.events.pop()!)
    }
    let nextBefore: string | undefined
    if (page.events.length || page.cursor) {
      nextBefore = randomUUID()
      if (this.pending.size >= 12) this.pending.delete(this.pending.keys().next().value!)
      this.pending.set(nextBefore, page)
    }
    return {
      source: page.source,
      nextBefore,
      clipped: page.clipped,
      ...(terminal ? { text: events.map((e) => e.text).join('\n') } : { events })
    }
  }
}
