import { statSync } from 'fs'
import { delimiter, dirname, isAbsolute, join } from 'path'
import { app } from 'electron'
import { taskLaunch } from './agentCommands'
import { shellArgv } from './platform'
import type { AgentKind, PersistedState } from '../shared/types'
import { requireAgentCheckout } from './services/workspaceAccess'
import { terminalId } from '../shared/contracts'
import { resumeCommand, resumeEnv } from './resume'
import { ensureServer, listSessions, request } from './litemux'
import { runtimeStateFile, sessionPrefix } from './runtime'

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

export function litemuxInfo(): string {
  return runtimeStateFile(join(app.getPath('userData'), 'litemux'))
}

const INHERITED_SESSION_VAR =
  /^(VIDE_RESUME_FILE|VIDE_AGENT_KIND|TMUX|TMUX_PANE|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|CHILD_SESSION|SESSION_\w+|MESSAGING_\w+))$/

function sessionEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !INHERITED_SESSION_VAR.test(key)))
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
  if (owned.some((s) => !terminalId.safeParse(s.name.slice(prefix.length)).success)) {
    throw new Error(
      'Older Vide terminals are still running. Open the previous version, close its terminal tabs, then relaunch this version.'
    )
  }
  return new Set(owned.map((s) => s.name))
}

// portable-pty silently substitutes the user's home for an invalid cwd.
function availableDirectory(cwd: string): boolean {
  try {
    return isAbsolute(cwd) && statSync(cwd).isDirectory()
  } catch {
    return false
  }
}

export function requireTerminalDirectory(cwd: string): void {
  if (!availableDirectory(cwd)) throw new Error('Workspace directory is missing or inaccessible: ' + cwd)
}

export async function launch(
  name: string,
  cwd: string,
  shell: string,
  command: string,
  capture: Record<string, string>,
  prompt?: string
): Promise<void> {
  // The directory may have disappeared while starting the server.
  requireTerminalDirectory(cwd)
  const env = { ...sessionEnv(buildEnv()), ...capture }
  env.VIDE_TERMINAL_ID = name.slice(sessionPrefix().length)
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = [dirname(nativeBinary('session-hook')), env[pathKey]].filter(Boolean).join(delimiter)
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
export async function resumeConversations(
  saved: PersistedState,
  kinds: AgentKind[],
  shell: string,
  inventory?: ReadonlySet<string>
): Promise<void> {
  const live = inventory ?? (await inspectSessions())
  const pending = saved.agents.flatMap((agent) => {
    if (live.has(sessionName(agent.id))) return []
    const kind = kinds.find((k) => k.id === agent.kindId)
    if (!kind) return []
    const command = resumeCommand(litemuxInfo(), agent.id, kind)
    return command && availableDirectory(agent.cwd) ? [{ agent, kind, command }] : []
  })
  let started = false
  for (const { agent, kind, command } of pending) {
    const name = sessionName(agent.id)
    try {
      await requireAgentCheckout(saved, agent)
    } catch (error) {
      console.error('[vide/resume] Invalid checkout', name, error)
      continue
    }
    if (!started) {
      await ensureServer(nativeBinary('litemux'), litemuxInfo())
      started = true
    }
    try {
      await launch(name, agent.cwd, shell, command, resumeEnv(litemuxInfo(), agent.id, kind.id, kind.command))
    } catch (error) {
      console.error('[vide/resume] Could not restart', name, error)
    }
  }
}

export function serverAbsent(error: NodeJS.ErrnoException): boolean {
  return error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
}

// A transient timeout must not be interpreted as a missing shell.
export async function sessionExists(name: string): Promise<boolean> {
  try {
    return (await listSessions(litemuxInfo())).some((s) => s.name === name)
  } catch (error) {
    if (serverAbsent(error as NodeJS.ErrnoException)) return false
    throw error
  }
}

export async function reapOrphanSessions(live: Set<string>, keepNames: Set<string>): Promise<void> {
  for (const name of live) {
    if (keepNames.has(name)) continue
    await request(litemuxInfo(), { op: 'kill', name }).catch((error) => console.warn('[vide/reap]', name, error))
  }
}
