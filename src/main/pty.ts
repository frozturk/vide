import { FileShares } from './fileShares'
import { codex } from '../shared/providers'
import type { SessionAgent } from '../shared/types'
import {
  claudeTranscriptHint,
  conversationId,
  forgetConversation,
  rememberConversation,
  resumeCommand,
  resumeEnv
} from './resume'
import { readClaudeHistory } from './chatClaude'
import { TerminalAttachment } from './terminalAttachment'
import { ensureServer, listSessions, request } from './litemux'
import {
  launch,
  requireTerminalDirectory,
  litemuxInfo,
  nativeBinary,
  sessionName,
  sessionExists,
  serverAbsent
} from './terminalSessions'
export {
  canResume,
  nativeBinary,
  inspectSessions,
  reapOrphanSessions,
  sessionName,
  resumeConversations
} from './terminalSessions'
import { broadcast, DESKTOP, post } from './clients'
import { lastStates, lastTitles, lastReplies, publishActivity, startPolling } from './terminalMetadata'
import { parseState, stateAfterInput } from './agentHooks'

export function terminalReadTarget(agent: SessionAgent) {
  const threadId = ['codex', 'claude'].includes(agent.kindId) ? conversationId(litemuxInfo(), agent.id) : null
  return { native: false, threadId: threadId ?? undefined }
}

export function readClaudeTerminal(agent: SessionAgent, id: string, cursor: string | undefined, signal: AbortSignal) {
  return readClaudeHistory(agent.cwd, id, cursor, signal, claudeTranscriptHint(litemuxInfo(), agent.id))
}

interface Entry {
  p: TerminalAttachment
  agentId: string
  kindId: string
  clientId: string
  sessionName: string
  alive: boolean
  opening: boolean
  exit?: { exitCode: number; resumable: boolean }
  size: Size | null
}

interface Size {
  cols: number
  rows: number
}

let shuttingDown = false
const ptys = new Map<string, Map<string, Entry>>()
const views = new Map<string, string | null>()
export const fileShares = new FileShares(views)
const applied = new Map<string, Size>()
const transfers = new Map<string, { edited: boolean; closing: boolean }>()

export function beginShutdown(): void {
  shuttingDown = true
}

function entryOf(clientId: string, agentId: string): Entry | undefined {
  return ptys.get(agentId)?.get(clientId)
}

export async function spawnPty(
  clientId: string,
  agentId: string,
  shell: string,
  command: string,
  cwd: string,
  kindId: string,
  prompt?: string
): Promise<void> {
  requireTerminalDirectory(cwd)
  const name = sessionName(agentId)
  await ensureServer(nativeBinary('litemux'), litemuxInfo())
  await launch(name, cwd, shell, command, resumeEnv(litemuxInfo(), agentId, kindId, command), prompt)
  // Unviewed attachments prevent litemux from answering startup queries.
  // Remote clients attach after receiving the ID and selecting the tab.
  if (!prompt && clientId === DESKTOP) await attachInternal(clientId, agentId, name, kindId)
}

let onNaturalExit: (agentId: string) => boolean = () => false
export function monitorTerminalExits(handle: typeof onNaturalExit) {
  onNaturalExit = handle
}

async function attachInternal(clientId: string, agentId: string, name: string, kindId: string): Promise<void> {
  const clients = ptys.get(agentId) ?? new Map<string, Entry>()
  const existing = clients.get(clientId)
  if (existing && !existing.exit) return
  const p = new TerminalAttachment(litemuxInfo(), name, {
    data(data) {
      if (entry.alive) post(clientId, 'pty:data', { agentId, data })
    },
    connected(connected) {
      if (!entry.alive || entry.exit) return
      if (!connected) return post(clientId, 'pty:state', { agentId, state: 'disconnected', activity: null })
      applied.delete(agentId)
      applySize(agentId)
      sendMetadata(clientId, entry, true)
    },
    exit(code) {
      if (shuttingDown || !entry.alive || entry.exit || transfers.get(agentId)?.closing) return
      // An exit frame from any client is authoritative. When inventory
      // notices the process is gone first, let live sockets drain their frames.
      if (code === undefined && [...clients.values()].some((e) => e.p.connected)) return p.retry()
      const exitCode = code ?? -1
      const resumable = exitCode !== 0 && Boolean(conversationId(litemuxInfo(), agentId))
      const exit = { exitCode, resumable }
      for (const client of clients.values()) {
        client.exit = exit
        client.p.stopRecovery()
      }
      if (exitCode === 0) forgetConversation(litemuxInfo(), agentId)
      fileShares.clear(agentId)
      broadcast('pty:exit', { agentId, ...exit })
      if (!resumable && onNaturalExit(agentId)) clearPty(agentId)
    }
  })
  const entry: Entry = { p, agentId, kindId, clientId, sessionName: name, alive: true, opening: true, size: null }
  clients.set(clientId, entry)
  ptys.set(agentId, clients)
  try {
    await p.connect()
  } catch (error) {
    if (!entry.alive) return
    if (serverAbsent(error as NodeJS.ErrnoException) || (error as NodeJS.ErrnoException).code === 'SESSION_MISSING') {
      detachFrom(agentId, clientId)
      throw error
    }
    console.warn('[vide/terminal] Retrying attachment', name, error)
    p.retry()
    return
  } finally {
    entry.opening = false
  }
  if (!entry.alive) return
  interrupted.delete(agentId)
  sendMetadata(clientId, entry)
}

function sendMetadata(clientId: string, entry: Entry, recovered = false): void {
  const { agentId, exit } = entry
  const title = lastTitles.get(agentId)
  if (title) post(clientId, 'pty:title', { agentId, title })
  const reply = lastReplies.get(agentId)
  if (reply) post(clientId, 'pty:reply', { agentId, ...reply })
  if (exit) {
    post(clientId, 'pty:exit', { agentId, ...exit })
    return
  }
  // Sidebar sync can borrow another client's session metadata. Socket
  // connectivity belongs only to the client that opened the attachment.
  if (entry.clientId === clientId && !entry.p.connected) {
    // A sidebar sync can arrive during the initial attach. That attempt
    // reports its own outcome, and has not lost a socket yet.
    if (!entry.opening) post(clientId, 'pty:state', { agentId, state: 'disconnected', activity: null })
    return
  }
  sendActivity(clientId, entry, recovered)
}

function sendActivity(clientId: string, { agentId, kindId }: Entry, recovered = false): void {
  const state = parseState(lastStates.get(agentId) ?? '', kindId)
  // A reconnected viewer may still show an earlier exit for this ID if
  // the host resumed it. Shells without hooks start in the idle state.
  if (state || recovered || clientId !== DESKTOP)
    post(clientId, 'pty:state', { agentId, ...(state ?? { state: 'idle', activity: null }) })
}

// A failed resume has no live socket to retain its exit status.
const interrupted = new Set<string>()
export function markInterrupted(agentId: string) {
  interrupted.add(agentId)
  broadcast('pty:exit', { agentId, exitCode: -1, resumable: true })
}

// Replay current sidebar data once the remote renderer has its inventory.
// Only screen bytes and terminal input require a live viewer attachment.
export function syncPtyMetadata(clientId: string): void {
  for (const agentId of interrupted) post(clientId, 'pty:exit', { agentId, exitCode: -1, resumable: true })
  for (const clients of ptys.values()) {
    const entry = clients.get(clientId) ?? clients.get(DESKTOP) ?? clients.values().next().value
    if (entry) sendMetadata(clientId, entry)
  }
}

export async function attachPty(clientId: string, agentId: string, kindId: string): Promise<boolean> {
  const name = sessionName(agentId)
  if (clientId !== DESKTOP && views.get(clientId) !== agentId) return false
  try {
    await attachInternal(clientId, agentId, name, kindId)
    return true
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (serverAbsent(err) || err.code === 'SESSION_MISSING') return false
    throw error
  }
}

export function writePty(clientId: string, agentId: string, data: string): void {
  const transfer = transfers.get(agentId)
  if (transfer?.closing) return
  if (transfer) transfer.edited = true
  const e = entryOf(clientId, agentId)
  if (!e || !e.alive || e.exit || !e.p.connected) return
  e.p.write(data)
  const next = stateAfterInput(lastStates.get(agentId), data, e.kindId)
  if (next) {
    lastStates.set(agentId, next)
    void request(litemuxInfo(), { op: 'state', name: e.sessionName, value: next }).catch(() => {})
    publishActivity(ptys, agentId, parseState(next, e.kindId)!)
  }
}

export function smallestSize(sizes: Size[]): Size | null {
  if (!sizes.length) return null
  return { cols: Math.min(...sizes.map((s) => s.cols)), rows: Math.min(...sizes.map((s) => s.rows)) }
}

function applySize(agentId: string): void {
  const live = [...(ptys.get(agentId)?.values() ?? [])].filter((e) => e.alive && !e.exit && e.p.connected)
  const size = smallestSize(live.flatMap((e) => (views.get(e.clientId) === agentId && e.size ? [e.size] : [])))
  const last = applied.get(agentId)
  if (!size || !live.length || (last?.cols === size.cols && last.rows === size.rows)) return
  applied.set(agentId, size)
  live[0].p.resize(size.cols, size.rows)
}

export function resizePty(clientId: string, agentId: string, cols: number, rows: number): void {
  const e = entryOf(clientId, agentId)
  if (!e || !e.alive || e.exit || cols < 2 || rows < 2) return
  e.size = { cols, rows }
  applySize(agentId)
}

export function viewPty(clientId: string, agentId: string | null): void {
  const previous = views.get(clientId)
  views.set(clientId, agentId)
  if (previous) {
    // A hidden remote tab must not become the primary terminal responder.
    if (clientId !== DESKTOP) {
      const entry = entryOf(clientId, previous)
      // Detaching cancels recovery. Replace a socket-specific warning with
      // the session's last activity even if the shell never emits another hook.
      if (entry && !entry.opening && !entry.exit && !entry.p.connected) sendActivity(clientId, entry)
      detachFrom(previous, clientId)
    }
    applySize(previous)
  }
  if (agentId) {
    fileShares.sync(clientId, agentId)
    applySize(agentId)
  }
}

export async function killPty(agent: Pick<SessionAgent, 'id' | 'kindId' | 'cwd'>): Promise<void> {
  const name = sessionName(agent.id)
  await request(litemuxInfo(), { op: 'kill', name }).catch(async (error) => {
    if (serverAbsent(error)) return
    // The last shell can exit and stop litemux before it answers our kill.
    if (error.code === 'ECONNRESET' && !(await sessionExists(name))) return
    throw error
  })
  clearPty(agent.id)
}

function clearPty(agentId: string, keepResume = false): void {
  fileShares.clear(agentId)
  const clients = ptys.get(agentId)
  interrupted.delete(agentId)
  if (!keepResume) forgetConversation(litemuxInfo(), agentId)
  lastStates.delete(agentId)
  lastTitles.delete(agentId)
  lastReplies.delete(agentId)
  applied.delete(agentId)
  if (clients) {
    for (const e of clients.values()) detachEntry(e)
    ptys.delete(agentId)
  }
}

export async function takeIdleCodex(
  agent: SessionAgent,
  inspect: (cwd: string, id: string) => Promise<{ task?: string; reply?: string }>
) {
  const info = litemuxInfo()
  const threadId = conversationId(info, agent.id)
  const name = sessionName(agent.id)
  if (transfers.has(agent.id)) throw new Error('Switch already in progress')
  const transfer = { edited: false, closing: false }
  transfers.set(agent.id, transfer)
  try {
    const current = (await listSessions(info)).find((s) => s.name === name)
    if (agent.kindId !== 'codex' || !threadId || current?.state !== 'idle')
      throw new Error('Switching requires an idle Codex session with recovery hooks.')
    const preview = await inspect(agent.cwd, threadId)
    // A user on another device can start work while Codex reads its history.
    const latest = (await listSessions(info)).find((s) => s.name === name)
    if (
      transfer.edited ||
      latest?.state !== 'idle' ||
      latest.pid !== current.pid ||
      latest.replyAt !== current.replyAt ||
      conversationId(info, agent.id) !== threadId
    )
      throw new Error('Codex session changed or busy')
    transfer.closing = true
    await request(info, { op: 'kill', name })
    clearPty(agent.id, true)
    return { threadId, ...preview }
  } finally {
    transfers.delete(agent.id)
  }
}

export function finishCodexTransfer(agentId: string, committed: boolean) {
  if (committed) forgetConversation(litemuxInfo(), agentId)
  else markInterrupted(agentId)
}

export async function resumeCodexPty(agent: SessionAgent, threadId: string, shell: string): Promise<void> {
  const info = litemuxInfo()
  const name = sessionName(agent.id)
  requireTerminalDirectory(agent.cwd)
  const kind = codex
  await ensureServer(nativeBinary('litemux'), info)
  if (agent.kindId !== kind.id || (await listSessions(info)).some((s) => s.name === name))
    throw new Error('Terminal unavailable or already open')
  rememberConversation(info, agent.id, threadId)
  const command = resumeCommand(info, agent.id, kind)!
  try {
    await launch(name, agent.cwd, shell, command, resumeEnv(info, agent.id, kind.id, kind.command))
  } catch (error) {
    forgetConversation(info, agent.id)
    throw error
  }
}

function detachFrom(agentId: string, clientId: string): void {
  const clients = ptys.get(agentId)
  const entry = clients?.get(clientId)
  if (!clients || !entry) return
  detachEntry(entry)
  clients.delete(clientId)
  if (!clients.size) ptys.delete(agentId)
}

export function detachClient(clientId: string): void {
  const viewed = views.get(clientId)
  views.delete(clientId)
  for (const agentId of ptys.keys()) detachFrom(agentId, clientId)
  if (viewed) applySize(viewed)
}

export function detachAll(): void {
  for (const clients of ptys.values()) {
    for (const e of clients.values()) detachEntry(e)
  }
  interrupted.clear()
  ptys.clear()
  views.clear()
  applied.clear()
}

function detachEntry(e: Entry): void {
  e.alive = false
  e.p.detach()
}

export function liveCount(): number {
  let n = 0
  for (const clients of ptys.values()) if ([...clients.values()].some((e) => !e.exit)) n++
  return n
}

export function startTitlePoller(save: (titles: ReadonlyMap<string, string>) => void) {
  startPolling(ptys, save)
}

export function describeWorker(agent: SessionAgent) {
  const attachments = [...(ptys.get(agent.id)?.values() ?? [])].filter((e) => e.alive && !e.exit)
  const live = attachments.some((e) => e.p.connected)
  const status = live ? parseState(lastStates.get(agent.id) ?? '', agent.kindId) : null
  return {
    state: status?.state ?? (live ? 'unknown' : attachments.length ? 'disconnected' : 'offline'),
    activity: status?.activity,
    reply: lastReplies.get(agent.id)?.text,
    replyAt: lastReplies.get(agent.id)?.at
  }
}

export async function sendWorkerMessage(agent: SessionAgent, text: string): Promise<void> {
  const entry = [...(ptys.get(agent.id)?.values() ?? [])].find((e) => e.alive && !e.exit && e.p.connected)
  const submit = entry?.p.writer()
  const sessions = await listSessions(litemuxInfo())
  const session = sessions.find((s) => s.name === entry?.sessionName)
  if (
    !entry ||
    !submit ||
    !entry.alive ||
    entry.exit ||
    entry.kindId !== agent.kindId ||
    session?.state !== 'idle' ||
    !conversationId(litemuxInfo(), agent.id)
  ) {
    throw new Error('No idle, tracked conversation. Open the terminal to continue.')
  }
  submit('\x1b[200~' + text + '\x1b[201~')
  await new Promise((resolve) => setTimeout(resolve, 80))
  if (!entry.alive || entry.exit) throw new Error('Terminal disconnected before submission')
  submit('\r')
}
