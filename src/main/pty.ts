import { statSync } from 'fs'
import { basename, isAbsolute, join } from 'path'
import { app } from 'electron'
import { shellArgv } from './platform'
import type { AgentKind, SessionAgent } from '../shared/types'
import { conversationId, forgetConversation, resumeCommand, resumeEnv } from './resume'
import { attach, ensureServer, listSessions, request, type Attached, type LitemuxSession } from './litemux'
import { runtimeStateFile, sessionPrefix } from './runtime'
import { DESKTOP, post } from './clients'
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

const INHERITED_SESSION_VAR = /^(VIDE_RESUME_FILE|VIDE_AGENT_KIND|TMUX|TMUX_PANE|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|CHILD_SESSION|SESSION_\w+|MESSAGING_\w+))$/

function sessionEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !INHERITED_SESSION_VAR.test(key)))
}

interface Entry {
  p: Attached
  agentId: string
  kindId?: string
  clientId: string
  sessionName: string
  alive: boolean
  exited: boolean
  size: Size | null
  stale: boolean
}

export interface Size {
  cols: number
  rows: number
}

let shuttingDown = false
const ptys = new Map<string, Map<string, Entry>>()
const views = new Map<string, string | null>()
const applied = new Map<string, Size>()

export function beginShutdown(): void {
  shuttingDown = true
}

function entryOf(clientId: string, agentId: string): Entry | undefined {
  return ptys.get(agentId)?.get(clientId)
}

function sanitize(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'session'
}

export function sessionName(agentId: string, kindId?: string, cwd?: string): string {
  const prefix = sessionPrefix()
  if (!agentId) return `${prefix}session`
  const short = agentId.slice(0, 6)
  if (kindId && cwd) {
    return `${prefix}${sanitize(kindId)}-${sanitize(basename(cwd))}-${short}`
  }
  return `${prefix}${short}`
}

async function launch(name: string, cwd: string, shell: string, command: string, capture: Record<string, string>): Promise<void> {
  const env = { ...sessionEnv(buildEnv()), ...capture }
  await request(litemuxInfo(), { op: 'spawn', name, cwd, argv: shellArgv(shell, command), env, cols: 80, rows: 24 })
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
    const name = sessionName(agent.id, kind.id, agent.cwd)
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
  kindId?: string
): Promise<void> {
  const name = sessionName(agentId, kindId, cwd)
  await ensureServer(nativeBinary('litemux'), litemuxInfo())
  await launch(name, cwd, shell, command, resumeEnv(litemuxInfo(), agentId, kindId ?? '', command))
  await attachInternal(clientId, agentId, name, kindId)
}

async function attachInternal(clientId: string, agentId: string, name: string, kindId?: string): Promise<void> {
  const p = await attach(litemuxInfo(), name)
  const entry: Entry = { p, agentId, kindId, clientId, sessionName: name, alive: true, exited: false, size: null, stale: false }
  const clients = ptys.get(agentId) ?? new Map<string, Entry>()
  clients.set(clientId, entry)
  ptys.set(agentId, clients)
  p.onData((data) => {
    if (!entry.alive) return
    if (clientId !== DESKTOP && views.get(clientId) !== agentId) {
      entry.stale = true
      return
    }
    post(clientId, 'pty:data', { agentId, data })
  })
  p.onExit(({ exitCode }) => {
    entry.exited = true
    if (shuttingDown || !entry.alive) return
    if (exitCode === 0) forgetConversation(litemuxInfo(), agentId)
    const resumable = exitCode !== 0 && Boolean(conversationId(litemuxInfo(), agentId))
    post(clientId, 'pty:exit', { agentId, exitCode, resumable })
  })
  const title = lastTitles.get(agentId)
  if (title) post(clientId, 'pty:title', { agentId, title })
  const state = parseState(lastStates.get(agentId) ?? '', kindId)
  if (state) post(clientId, 'pty:state', { agentId, ...state })
  const reply = lastReplies.get(agentId)
  if (reply) post(clientId, 'pty:reply', { agentId, ...reply })
}

export async function attachPty(clientId: string, agentId: string, kindId?: string, cwd?: string): Promise<boolean> {
  const name = sessionName(agentId, kindId, cwd)
  if (!(await litemuxSessions()).some((s) => s.name === name)) return false
  const existing = entryOf(clientId, agentId)
  if (existing && !existing.exited) return true
  await attachInternal(clientId, agentId, name, kindId)
  return true
}

function litemuxSessions(): Promise<LitemuxSession[]> {
  return listSessions(litemuxInfo()).catch(() => [])
}

export function writePty(clientId: string, agentId: string, data: string): void {
  const e = entryOf(clientId, agentId)
  if (!e || !e.alive || e.exited) return
  e.p.write(data)
  const next = stateAfterInput(lastStates.get(agentId), data, e.kindId)
  if (next) {
    lastStates.set(agentId, next)
    void request(litemuxInfo(), { op: 'state', name: e.sessionName, value: next }).catch(() => {})
    for (const c of ptys.get(agentId)?.values() ?? []) post(c.clientId, 'pty:state', { agentId, ...parseState(next, e.kindId)! })
  }
}

export function smallestSize(sizes: Size[]): Size | null {
  if (!sizes.length) return null
  return { cols: Math.min(...sizes.map((s) => s.cols)), rows: Math.min(...sizes.map((s) => s.rows)) }
}

function applySize(agentId: string): void {
  const live = [...(ptys.get(agentId)?.values() ?? [])].filter((e) => e.alive && !e.exited)
  const size = smallestSize(live.flatMap((e) => (views.get(e.clientId) === agentId && e.size ? [e.size] : [])))
  const last = applied.get(agentId)
  if (!size || !live.length || (last?.cols === size.cols && last.rows === size.rows)) return
  applied.set(agentId, size)
  live[0].p.resize(size.cols, size.rows)
}

export function resizePty(clientId: string, agentId: string, cols: number, rows: number): void {
  const e = entryOf(clientId, agentId)
  if (!e || !e.alive || e.exited || cols < 2 || rows < 2) return
  e.size = { cols, rows }
  applySize(agentId)
}

async function refresh(old: Entry): Promise<void> {
  old.stale = false
  await attachInternal(old.clientId, old.agentId, old.sessionName, old.kindId)
  const next = entryOf(old.clientId, old.agentId)
  if (!next || next === old) return
  next.size = old.size
  detachEntry(old)
}

export function viewPty(clientId: string, agentId: string | null): void {
  const previous = views.get(clientId)
  views.set(clientId, agentId)
  if (previous && previous !== agentId) applySize(previous)
  if (!agentId) return
  const e = entryOf(clientId, agentId)
  if (e?.stale && e.alive && !e.exited) void refresh(e).catch(() => {})
  applySize(agentId)
}

export async function killPty(agentId: string): Promise<void> {
  const clients = ptys.get(agentId)
  const name = clients?.values().next().value?.sessionName ?? sessionName(agentId)
  await request(litemuxInfo(), { op: 'kill', name }).catch(() => {})
  forgetConversation(litemuxInfo(), agentId)
  lastReplies.delete(agentId)
  applied.delete(agentId)
  if (clients) {
    for (const e of clients.values()) detachEntry(e)
    ptys.delete(agentId)
  }
}

export function detachClient(clientId: string): void {
  const viewed = views.get(clientId)
  views.delete(clientId)
  for (const [agentId, clients] of ptys) {
    const e = clients.get(clientId)
    if (!e) continue
    detachEntry(e)
    clients.delete(clientId)
    if (!clients.size) ptys.delete(agentId)
  }
  if (viewed) applySize(viewed)
}

export function detachAll(): void {
  for (const clients of ptys.values()) {
    for (const e of clients.values()) detachEntry(e)
  }
  ptys.clear()
  views.clear()
  applied.clear()
}

function detachEntry(e: Entry): void {
  e.alive = false
  if (!e.exited) e.p.kill()
}

export function liveCount(): number {
  let n = 0
  for (const clients of ptys.values()) if ([...clients.values()].some((e) => !e.exited)) n++
  return n
}

export async function reapOrphanSessions(keepNames: Set<string>): Promise<void> {
  for (const { name } of await litemuxSessions()) {
    if (keepNames.has(name)) continue
    await request(litemuxInfo(), { op: 'kill', name }).catch(() => {})
    console.log('[vide/reap] killed orphan session:', name)
  }
}

let titleTimer: ReturnType<typeof setInterval> | null = null
const lastTitles = new Map<string, string>()
const lastStates = new Map<string, string>()
const lastReplies = new Map<string, Reply>()

export function startTitlePoller(): void {
  if (titleTimer) return
  titleTimer = setInterval(pollTitles, 1000)
}

async function pollTitles(): Promise<void> {
  if (!ptys.size) return
  const sessions = new Map((await litemuxSessions()).map((s) => [s.name, s]))
  for (const [agentId, clients] of ptys) {
    const entry = [...clients.values()].find((e) => !e.exited)
    const session = entry && sessions.get(entry.sessionName)
    if (!session) continue
    const text = session.replyAt > (lastReplies.get(agentId)?.at ?? 0) ? replyText(session.reply) : null
    if (text) {
      const reply = { text, at: session.replyAt }
      lastReplies.set(agentId, reply)
      for (const e of clients.values()) post(e.clientId, 'pty:reply', { agentId, ...reply })
    }
    const state = parseState(session.state, entry.kindId)
    if (state && lastStates.get(agentId) !== session.state) {
      lastStates.set(agentId, session.state)
      for (const e of clients.values()) post(e.clientId, 'pty:state', { agentId, ...state })
    }
    const title = session.title.trim()
    if (!title || lastTitles.get(agentId) === title) continue
    lastTitles.set(agentId, title)
    for (const e of clients.values()) post(e.clientId, 'pty:title', { agentId, title })
  }
}
