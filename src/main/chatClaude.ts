import { z } from 'zod'
import { open, realpath, stat, type FileHandle } from 'fs/promises'
import { homedir } from 'os'
import { isAbsolute, join, relative, resolve, sep } from 'path'
import type { HistoryBatch, HistoryEvent } from './chatReads'

const BATCH_BYTES = 128 * 1024
const MAX_RECORD_BYTES = 2 * 1024 * 1024

// A hook path is a hint, never a request to read an arbitrary file. Check
// the resolved location as well as the session and checkout on each record.
function sessionPath(root: string, path: string, id: string): boolean {
  const local = relative(root, path)
  const parts = local.split(sep)
  if (isAbsolute(local) || parts[0] === '..') return false
  return (
    (parts.length === 2 && parts[1] === id + '.jsonl') ||
    (parts.length === 3 && parts[1] === id && parts[2] === 'transcript.jsonl')
  )
}

async function locate(cwd: string, id: string, hint?: string): Promise<string> {
  const configured = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')
  const root = await realpath(configured)
  const project = join(root, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  const candidates = [hint, join(project, id + '.jsonl'), join(project, id, 'transcript.jsonl')]
  for (const candidate of candidates) {
    if (
      !candidate ||
      !isAbsolute(candidate) ||
      !(sessionPath(root, candidate, id) || sessionPath(configured, candidate, id))
    )
      continue
    const path = await realpath(candidate).catch(() => undefined)
    if (path && sessionPath(root, path, id) && (await stat(path)).isFile()) return path
  }
  throw new Error('Missing transcript')
}

const text = z.string()
const blockSchema = z.object({
  type: text,
  name: text.optional(),
  text: text.optional(),
  input: z.object({ command: text.optional(), file_path: text.optional() }).nullish(),
  content: z.union([text, z.array(z.object({ type: text, text: text.optional() }))]).nullish(),
  is_error: z.boolean().optional()
})
type Block = z.infer<typeof blockSchema>
const transcript = z.object({
  sessionId: text,
  cwd: text,
  type: z.enum(['user', 'assistant']),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  message: z.object({ role: text, content: z.union([text, z.unknown().array()]) })
})

function visibleText(content: Block['content']): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

function recordEvents(line: string, id: string, directories: Set<string>): HistoryEvent[] {
  let record
  try {
    record = transcript.parse(JSON.parse(line))
  } catch {
    return []
  } // The last write can still be in progress.
  if (
    record?.sessionId !== id ||
    record.isSidechain ||
    record.isMeta ||
    record.isCompactSummary ||
    typeof record.cwd !== 'string' ||
    !isAbsolute(record.cwd) ||
    !directories.has(resolve(record.cwd))
  )
    return []
  const { type, message } = record
  if ((type !== 'user' && type !== 'assistant') || message?.role !== type) return []
  const content = message.content
  if (typeof content === 'string') return content ? [{ kind: type, text: content }] : []
  if (!Array.isArray(content)) return []
  const events: HistoryEvent[] = []
  for (const raw of content) {
    const parsed = blockSchema.safeParse(raw)
    if (!parsed.success) continue
    const block = parsed.data
    if (block?.type === 'text' && typeof block.text === 'string' && block.text)
      events.push({ kind: type, text: block.text })
    if (type === 'assistant' && block?.type === 'tool_use' && typeof block.name === 'string') {
      // Avoid copying full tool inputs, including write bodies, into the coordinator.
      const detail = block.name === 'Bash' ? block.input?.command : block.input?.file_path
      events.push({ kind: 'tool', text: typeof detail === 'string' ? block.name + ' · ' + detail : block.name })
    }
    if (type === 'user' && block?.type === 'tool_result') {
      const text = visibleText(block.content)
      events.push({ kind: 'result', text: (block.is_error ? 'Error: ' : '') + (text || '[no text output]') })
    }
  }
  return events
}

// Anchor earlier pages to byte offsets so live appends never shift the
// boundary. Only grow the window for a single unusually long JSON line.
async function windowBefore(file: FileHandle, end: number, signal: AbortSignal) {
  for (let size = BATCH_BYTES; ; size *= 2) {
    signal.throwIfAborted()
    const start = Math.max(0, end - size)
    const buffer = Buffer.alloc(end - start)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
    if (bytesRead !== buffer.length) throw new Error('Transcript changed')
    if (!start) return { text: buffer.toString(), before: 0 }
    const newline = buffer.indexOf(10)
    if (newline >= 0 && newline < buffer.length - 1) {
      return { text: buffer.toString('utf8', newline + 1), before: start + newline + 1 }
    }
    if (size >= MAX_RECORD_BYTES) return { text: '', before: start, skipped: true }
  }
}

export async function readClaudeHistory(
  cwd: string,
  id: string,
  cursor: string | undefined,
  signal: AbortSignal,
  hint?: string
): Promise<HistoryBatch> {
  signal.throwIfAborted()
  try {
    const directories = new Set([resolve(cwd), await realpath(cwd)])
    const path = await locate(cwd, id, hint)
    const file = await open(path, 'r')
    try {
      const stat = await file.stat()
      const key = stat.dev + ':' + stat.ino + ':'
      const end = cursor === undefined ? stat.size : cursor.startsWith(key) ? Number(cursor.slice(key.length)) : NaN
      if (!stat.isFile() || !Number.isSafeInteger(end) || end < 0 || end > stat.size)
        throw new Error('Transcript changed')
      const { text, before, skipped } = await windowBefore(file, end, signal)
      signal.throwIfAborted()
      const events = text.split('\n').flatMap((line) => (line ? recordEvents(line, id, directories) : []))
      if (skipped) events.push({ kind: 'notice', text: 'Oversized transcript record omitted.' })
      return { events, cursor: before ? key + before : undefined }
    } finally {
      await file.close()
    }
  } catch {
    signal.throwIfAborted()
    throw new Error('Claude Code history unavailable for this checkout. Try vide_terminal for recent output.')
  }
}
