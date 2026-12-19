import { basename, dirname } from 'path'
import { randomUUID } from 'crypto'
import { readFileSync, writeFileSync, renameSync, statSync } from 'fs'
import { z } from 'zod'
import { message, worker, settings } from '../shared/contracts'

const trackedJob = worker.extend({
  native: z.boolean(),
  name: z.string(),
  task: z.string(),
  reply: z.string().optional(),
  group: z.string(),
  started: z.number(),
  replyAt: z.number().optional(),
  threadId: z.string().min(1).optional(),
  summarize: z.boolean(),
  settings,
  baseline: z.number()
})
const handoff = z.object({ next: trackedJob, notice: message })
const historySchema = z.object({
  messages: message.array(),
  jobs: trackedJob.array().refine((jobs) => new Set(jobs.map((j) => j.agentId)).size === jobs.length),
  settings,
  threadId: z.string().optional(),
  interrupted: z.boolean().optional(),
  handoff: handoff.extend({ id: z.uuid() }).optional()
})
export type History = z.infer<typeof historySchema>
export type TrackedJob = z.infer<typeof trackedJob>
type Handoff = z.infer<typeof handoff>

function applyHandoff(history: History, { next, notice }: Handoff) {
  const index = history.jobs.findIndex((j) => j.agentId === next.agentId)
  if (index !== -1) history.jobs.splice(index, 1)
  history.jobs.push(next)
  history.messages.push(notice)
}

interface StoredChat {
  file: string
  history: History
}

export function save(c: StoredChat): void {
  const snapshot = historySchema.parse({ ...c.history, messages: c.history.messages.slice(-150) })
  writeFileSync(c.file + '.tmp', JSON.stringify(snapshot), { mode: 0o600 })
  renameSync(c.file + '.tmp', c.file)
  if (c.history.messages.length > 150) c.history.messages.splice(0, c.history.messages.length - 150)
}

export function readHistory(file: string, lastHandoff: string | undefined): History | undefined {
  let history: History
  try {
    history = historySchema.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    // Windows also reports ENOENT when a regular file blocks the history directory.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const parent = statSync(dirname(file), { throwIfNoEntry: false })
      if (!parent || parent.isDirectory()) return undefined
    }
    throw new Error(
      'Cannot read chat history for ' +
        basename(file, '.json') +
        '. Repair or restore its history file on the host. The original file was left untouched.'
    )
  }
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
