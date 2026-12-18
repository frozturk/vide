import { statSync } from 'fs'
import { isAbsolute, join } from 'path'
import { app } from 'electron'
import { codex, taskLaunch } from './agentCommands'
import { shellArgv } from './platform'
import type { AgentKind, SessionAgent } from '../shared/types'
import {
  isUUID,
  claudeTranscriptHint,
  conversationId,
  forgetConversation,
  rememberConversation,
  resumeCommand,
  resumeEnv
} from './resume'
import { readClaudeHistory } from './chatClaude'
import { TerminalAttachment } from './terminalAttachment'
import { ensureServer, listSessions, request, type LitemuxSession } from './litemux'
import { runtimeStateFile, sessionPrefix } from './runtime'
import { broadcast, DESKTOP, post } from './clients'
import { parseState, replyText, stateAfterInput, type Reply } from './agentHooks'

function buildEnv(): Record<string, string> {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG
  if (!locale || !/utf-?8/i.test(locale)) {
    env.LANG = 'en_US.UTF-8'
    env.LC_CTYPE = 'en_US.UTF-8'
  }
  return env
}

export function nativeBinary(tool: 'litemux' | 'session-hook'): string {
  const bin = tool === 'litemux' ? tool : 'vide-session-hook'
  const name = process.platform === 'win32' ? `${bin}.exe` : bin
  return app.isPackaged ? join(process.resourcesPath, name) : join(app.getAppPath(), tool, 'target', 'release', name)
}

function litemuxInfo(): string {
  return runtimeStateFile(join(app.getPath('userData'), 'litemux'))
}

export function terminalReadTarget(agent: SessionAgent) {
  const threadId = ['codex', 'claude'].includes(agent.kindId) ? conversationId(litemuxInfo(), agent.id) : null
  return { native: false, threadId: threadId ?? undefined }
}

export function readClaudeTerminal(agent: SessionAgent, id: string, cursor: string | undefined, signal: AbortSignal) {
  return readClaudeHistory(agent.cwd, id, cursor, signal, claudeTranscriptHint(litemuxInfo(), agent.id))
}

const INHERITED_SESSION_VAR =
  /^(VIDE_RESUME_FILE|VIDE_AGENT_KIND|TMUX|TMUX_PANE|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|CHILD_SESSION|SESSION_\w+|MESSAGING_\w+))$/

function sessionEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !INHERITED_SESSION_VAR.test(key)))
}

interface Entry {
  p: TerminalAttachment
  agentId: string
  kindId: string
  clientId: string
  sessionName: string
  alive: boolean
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
const applied = new Map<string, Size>()
const transfers = new Map<string, { edited: boolean; closing: boolean }>()

export function beginShutdown(): void {
  shuttingDown = true
}

function entryOf(clientId: string, agentId: string): Entry | undefined {
  return ptys.get(agentId)?.get(clientId)
}

export function sessionName(agentId: string): string {
  return sessionPrefix() + agentId
}

export async function inspectSessions() {
  const sessions = await listSessions(litemuxInfo()).catch((error) => {
    if (serverAbsent(error)) return []
    throw error
  })
  const prefix = sessionPrefix()
  const owned = sessions.filter((s) => s.name.startsWith(prefix))
  if (owned.some((s) => !isUUID(s.name.slice(prefix.length)))) {
    throw new Error(
      'Older Vide terminals are still running. Open the previous version, close its terminal tabs, then relaunch this version.'
    )
  }
  return new Set(owned.map((s) => s.name))
}

async function launch(
  name: string,
  cwd: string,
  shell: string,
  command: string,
  capture: Record<string, string>,
  prompt?: string
): Promise<void> {
  const env = { ...sessionEnv(buildEnv()), ...capture }
  const task = prompt ? taskLaunch(command, prompt) : undefined
  if (task) Object.assign(env, task.env)
  const argv = task?.argv ?? shellArgv(shell, command)
  await request(litemuxInfo(), { op: 'spawn', name, cwd, argv, env, cols: 80, rows: 24 })
}

export function canResume(agentId: string, kind: AgentKind): boolean {
  return Boolean(resumeCommand(litemuxInfo(), agentId, kind))
}

// Run once before clients connect. Renderer reloads and web reconnects must
// only attach, never spawn a second copy of an agent.
export async function resumeConversations(saved: SessionAgent[], kinds: AgentKind[], shell: string): Promise<void> {
  const pending = saved.flatMap((agent) => {
    const kind = kinds.find((k) => k.id === agent.kindId)
    if (!kind || !agent.cwd || !isAbsolute(agent.cwd)) return []
    const command = resumeCommand(litemuxInfo(), agent.id, kind)
    if (!command) return []
    // portable-pty falls back to the home directory for a missing cwd.
    // Wait for the original workspace to be available instead.
    try {
      return statSync(agent.cwd).isDirectory() ? [{ agent, kind, command }] : []
    } catch {
      return []
    }
  })
  if (!pending.length) return
  await ensureServer(nativeBinary('litemux'), litemuxInfo())
  // A spawn with a duplicate name replaces the live terminal. Never treat a
  // failed list request as an empty server.
  const live = new Set((await listSessions(litemuxInfo())).map((s) => s.name))
  for (const { agent, kind, command } of pending) {
    const name = sessionName(agent.id)
    if (live.has(name)) continue
    try {
      await launch(name, agent.cwd, shell, command, resumeEnv(litemuxInfo(), agent.id, kind.id, kind.command))
      live.add(name)
    } catch (error) {
      console.error('[vide/resume] Could not restart', name, error)
    }
  }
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
    exit(exitCode) {
      if (shuttingDown || !entry.alive || transfers.get(agentId)?.closing) return
      const resumable = exitCode !== 0 && Boolean(conversationId(litemuxInfo(), agentId))
      entry.exit = { exitCode, resumable }
      if (clientId !== DESKTOP && clients.has(DESKTOP)) return
      if (exitCode === 0) forgetConversation(litemuxInfo(), agentId)
      broadcast('pty:exit', { agentId, ...entry.exit })
      if (!resumable && onNaturalExit(agentId)) clearPty(agentId)
    }
  })
  const entry: Entry = { p, agentId, kindId, clientId, sessionName: name, alive: true, size: null }
  clients.set(clientId, entry)
  ptys.set(agentId, clients)
  try {
    await p.connect()
  } catch (error) {
    if (!entry.alive) return
    if (serverAbsent(error as NodeJS.ErrnoException) || (error as Error).message === 'no such session') {
      detachFrom(agentId, clientId)
      throw error
    }
    console.warn('[vide/terminal] Retrying attachment', name, error)
    p.retry()
    return
  }
  if (!entry.alive) return
  interrupted.delete(agentId)
  if (clientId === DESKTOP) sendMetadata(clientId, entry)
}

function sendMetadata(clientId: string, entry: Entry, recovered = false): void {
  const { agentId, kindId, exit } = entry
  const title = lastTitles.get(agentId)
  if (title) post(clientId, 'pty:title', { agentId, title })
  const reply = lastReplies.get(agentId)
  if (reply) post(clientId, 'pty:reply', { agentId, ...reply })
  if (exit) {
    post(clientId, 'pty:exit', { agentId, ...exit })
    return
  }
  if (!entry.p.connected) {
    post(clientId, 'pty:state', { agentId, state: 'disconnected', activity: null })
    return
  }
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
    const entry = clients.get(DESKTOP) ?? clients.values().next().value
    if (entry) sendMetadata(clientId, entry)
  }
}

export async function attachPty(clientId: string, agentId: string, kindId: string): Promise<boolean> {
  const name = sessionName(agentId)
  if (!(await sessionExists(name))) return false
  const existing = entryOf(clientId, agentId)
  if (existing && !existing.exit) return true
  if (clientId === DESKTOP || views.get(clientId) === agentId) await attachInternal(clientId, agentId, name, kindId)
  return true
}

function serverAbsent(error: NodeJS.ErrnoException): boolean {
  return error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
}

// A transient timeout must not be interpreted as a missing shell.
async function sessionExists(name: string): Promise<boolean> {
  try {
    return (await listSessions(litemuxInfo())).some((s) => s.name === name)
  } catch (error) {
    if (serverAbsent(error as NodeJS.ErrnoException)) return false
    throw error
  }
}

function litemuxSessions(): Promise<LitemuxSession[]> {
  return listSessions(litemuxInfo()).catch(() => [])
}

export function writePty(clientId: string, agentId: string, data: string): void {
  const transfer = transfers.get(agentId)
  if (transfer?.closing) return
  if (transfer) transfer.edited = true
  const e = entryOf(clientId, agentId)
  if (!e || !e.alive || e.exit) return
  e.p.write(data)
  const next = stateAfterInput(lastStates.get(agentId), data, e.kindId)
  if (next) {
    lastStates.set(agentId, next)
    void request(litemuxInfo(), { op: 'state', name: e.sessionName, value: next }).catch(() => {})
    broadcast('pty:state', { agentId, ...parseState(next, e.kindId)! })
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
    if (clientId !== DESKTOP) detachFrom(previous, clientId)
    applySize(previous)
  }
  if (agentId) applySize(agentId)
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

export async function reapOrphanSessions(live: Set<string>, keepNames: Set<string>): Promise<void> {
  for (const name of live) {
    if (keepNames.has(name)) continue
    await request(litemuxInfo(), { op: 'kill', name }).catch(() => {})
    console.log('[vide/reap] killed orphan session:', name)
  }
}

let titleTimer: ReturnType<typeof setInterval> | null = null
const lastTitles = new Map<string, string>()
const lastStates = new Map<string, string>()
const lastReplies = new Map<string, Reply>()

type SaveTitles = (titles: ReadonlyMap<string, string>) => void

export function startTitlePoller(save: SaveTitles): void {
  if (titleTimer) return
  titleTimer = setInterval(
    () => void pollTitles(save).catch((error) => console.error('Title update failed', error)),
    1000
  )
}

async function pollTitles(save: SaveTitles): Promise<void> {
  const updates = new Map<string, string>()
  if (!ptys.size) return
  const sessions = new Map((await litemuxSessions()).map((s) => [s.name, s]))
  for (const [agentId, clients] of ptys) {
    const entry = [...clients.values()].find((e) => !e.exit)
    const session = entry && sessions.get(entry.sessionName)
    if (!session) continue
    const text = session.replyAt > (lastReplies.get(agentId)?.at ?? 0) ? replyText(session.reply) : null
    if (text) {
      const reply = { text, at: session.replyAt }
      lastReplies.set(agentId, reply)
      broadcast('pty:reply', { agentId, ...reply })
    }
    const state = parseState(session.state, entry.kindId)
    if (state && lastStates.get(agentId) !== session.state) {
      lastStates.set(agentId, session.state)
      broadcast('pty:state', { agentId, ...state })
    }
    const raw = session.title.trim()
    const title = raw
      .replace(
        /^[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\s]+/u,
        ''
      )
      .trim()
    if (!title || lastTitles.get(agentId) === title) continue
    updates.set(agentId, title)
    broadcast('pty:title', { agentId, title })
  }
  if (updates.size) {
    save(updates)
    for (const [id, title] of updates) if (ptys.has(id)) lastTitles.set(id, title)
  }
}

export function describeWorker(agent: SessionAgent) {
  const live = [...(ptys.get(agent.id)?.values() ?? [])].some((e) => e.alive && !e.exit && e.p.connected)
  const status = live ? parseState(lastStates.get(agent.id) ?? '', agent.kindId) : null
  return {
    state: status?.state ?? (live ? 'unknown' : 'offline'),
    activity: status?.activity,
    reply: lastReplies.get(agent.id)?.text,
    replyAt: lastReplies.get(agent.id)?.at
  }
}

export async function sendWorkerMessage(agent: SessionAgent, text: string): Promise<void> {
  const entry = [...(ptys.get(agent.id)?.values() ?? [])].find((e) => e.alive && !e.exit && e.p.connected)
  const sessions = await listSessions(litemuxInfo())
  const session = sessions.find((s) => s.name === entry?.sessionName)
  if (
    !entry ||
    !entry.alive ||
    entry.exit ||
    entry.kindId !== agent.kindId ||
    session?.state !== 'idle' ||
    !conversationId(litemuxInfo(), agent.id)
  ) {
    throw new Error('No idle, tracked conversation. Open the terminal to continue.')
  }
  entry.p.write('\x1b[200~' + text + '\x1b[201~')
  await new Promise((resolve) => setTimeout(resolve, 80))
  if (!entry.alive || !entry.p.connected || entry.exit) throw new Error('Terminal disconnected before submission')
  entry.p.write('\r')
}
