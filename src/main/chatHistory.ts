import { randomUUID } from 'crypto'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'fs'
import type { ChatMessage, ChatSettings } from '../shared/chat'
import type { TrackedJob } from './chatJobs'

interface Handoff {
  next: TrackedJob
  notice: ChatMessage
}

function applyHandoff(history: History, { next, notice }: Handoff) {
  const index = history.jobs.findIndex((j) => j.agentId === next.agentId)
  if (index !== -1) history.jobs.splice(index, 1)
  history.jobs.push(next)
  history.messages.push(notice)
}

export interface History {
  handoff?: Handoff & { id: string }
  messages: ChatMessage[]
  jobs: TrackedJob[]
  settings: ChatSettings
  threadId?: string
  interrupted?: boolean
}

interface StoredChat {
  file: string
  history: History
}

export function save(c: StoredChat): void {
  if (c.history.messages.length > 150) c.history.messages = c.history.messages.slice(-150)
  writeFileSync(c.file + '.tmp', JSON.stringify(c.history), { mode: 0o600 })
  renameSync(c.file + '.tmp', c.file)
}

export function readHistory(file: string, lastHandoff: string | undefined): History {
  const history: History = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { messages: [] }
  history.jobs ??= []
  history.settings ??= { summarize: true, native: false }
  if (history.handoff) {
    // Inventory and commit ID are renamed together. Terminal presence
    // alone cannot distinguish a rolled-back switch from a later close.
    if (lastHandoff && history.handoff.id === lastHandoff) applyHandoff(history, history.handoff)
    delete history.handoff
    save({ file, history })
  }
  if (history.interrupted) {
    history.messages.push({
      role: 'notice',
      text: 'Interrupted when Vide closed. Check progress before trying again.'
    })
    history.interrupted = false
  }

  return history
}

export function commitHandoff(c: StoredChat, handoff: Handoff, commitInventory: (handoffId: string) => void) {
  // Never relinquish the last durable copy of the Codex thread.
  // No asynchronous work between staging the switch and committing it.
  const id = randomUUID()
  save({ file: c.file, history: { ...c.history, handoff: { ...handoff, id } } })
  try {
    commitInventory(id)
  } catch (error) {
    save(c)
    throw error
  }
  applyHandoff(c.history, handoff)
}
