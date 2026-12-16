import { codexProvider, readCodexHistory, readConversation } from './chatCodex'
import { ChatService } from './chat'
import { acceptsPrompt } from './chatTools'
import { parseReferences } from './taskReferences'
import { overview } from '../shared/machines'
import { decideScript, prepareScript, type ScriptChat } from './lifecycle'
import { isDevelopmentRuntime } from './runtime'
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import { openFileInIde, openInIde } from './ide'
import { randomUUID } from 'crypto'
import { stat } from 'fs/promises'
import { homedir } from 'os'
import { basename, join, resolve } from 'path'
import type { Agent, AttachRequest, Config, KillRequest, ProjectAddRequest, SpawnRequest, WorkspaceAdoptRequest, WorkspaceCreateRequest, WorkspaceDeleteRequest } from '../shared/types'
import { configPath, getConfig, reloadConfig, saveConfig } from './config'
import { defaultShell } from './platform'
import {
  checkoutBranch,
  createWorktree,
  currentBranch,
  getDiff,
  gitLog,
  gitSummary,
  listBranches,
  listWorktreeBranches,
  orphanWorktrees,
  projectRootOf,
  removeWorktree,
  repoRoot,
  statusHash,
  worktreeStatus
} from './git'
import { killLocalServer, listLocalServers } from './ports'
import { describeWorker, sendWorkerMessage, attachPty, canResume, killPty, resizePty, sessionName, spawnPty, viewPty, writePty, resumeCodexPty, takeIdleCodex, terminalReadTarget, readClaudeTerminal } from './pty'
import { loadSession, loadRecent, saveRecent } from './session'
import type { RecentDir, SessionAgent, TerminalSnapshot } from '../shared/types'
import { loadState, saveState, saveWorkspaceReferences, updateAgents } from './state'
import { broadcast, DESKTOP, post } from './clients'
import { getBrowser, removeBrowserWorkspace } from './browser'
import { localFileUrl } from './browser-policy'
import { notifyChat } from './web'
import { enrollDesktop, leaveRelay, webInfo } from './enrollment'

export type Handler = (arg: any, clientId: string) => unknown

export function buildCommand(template: string): string {
  return template.replace('{prompt}', '').trim()
}

async function spawnAgent(req: SpawnRequest, clientId: string, prompt?: string): Promise<Agent> {
  const cfg = getConfig()
  const kind = cfg.agentKinds.find((k) => k.id === req.kindId)
  if (!kind) throw new Error(`unknown agent kind: ${req.kindId}`)
  if ((req.adoptWorktreePath || req.worktreeName?.trim()) && !(await repoRoot(req.cwd))) {
    throw new Error('Worktrees require a Git repository')
  }
  let cwd = req.cwd
  let worktreePath: string | undefined
  let worktreeBranch: string | undefined
  let baseSha: string | undefined
  if (req.adoptWorktreePath) {
    cwd = req.adoptWorktreePath
    worktreePath = cwd
    worktreeBranch = (await currentBranch(cwd)) ?? undefined
  } else if (req.worktreeName?.trim()) {
    const setup = await prepareScript('setup', await projectRootOf(req.cwd), req.worktreeName.trim(), cfg.shell || defaultShell(), clientId)
    const wt = await createWorktree(req.cwd, kind.id, req.worktreeName.trim(), req.baseBranch)
    await setup(wt.path)
    cwd = wt.path
    worktreePath = wt.path
    worktreeBranch = wt.branch
    baseSha = wt.baseSha
  }
  const root = await repoRoot(cwd)
  const projectRoot = await projectRootOf(cwd)
  const id = randomUUID()
  const sh = cfg.shell ?? defaultShell()
  const sName = sessionName(id, kind.id, cwd)
  if (prompt && !acceptsPrompt(kind)) throw new Error('Unsupported worker command')
  const command = buildCommand(kind.command)
  if (prompt) await spawnPty(clientId, id, sh, command, cwd, kind.id, prompt)
  else await spawnPty(clientId, id, sh, command, cwd, kind.id)
  return {
    id,
    workspaceId: req.workspaceId ?? '',
    kindId: kind.id,
    title: sName,
    sessionName: sName,
    cwd,
    repoRoot: root,
    projectRoot,
    worktreePath,
    worktreeBranch,
    baseSha,
    createdAt: Date.now()
  }
}

export function configFor(config: Config, clientId: string): Config {
  const { agentKinds, worktreeBase, shell, hideClaudeInputBox } = config
  return { agentKinds, worktreeBase, shell, hideClaudeInputBox, ...(clientId === DESKTOP ? { relayUrl: config.relayUrl } : {}) }
}

const MUTATIONS: Record<string, string> = {
  'config:save': 'config:changed',
  'agent:spawn': 'state:changed',
  'agent:kill': 'state:changed',
  'project:add': 'state:changed',
  'project:remove': 'state:changed',
  'workspace:create': 'state:changed',
  'workspace:adopt': 'state:changed',
  'workspace:delete': 'state:changed'
}

export const DESKTOP_ONLY = new Set(['config:open', 'open:ide', 'open:external', 'dialog:pickDirectory', 'clipboard:readText', 'web:info', 'web:enroll', 'web:leave', 'session:save', 'browser:snapshot', 'browser:open', 'browser:select', 'browser:close', 'browser:command', 'browser:layout'])

function toSessionAgent(agent: Agent, workspace?: { path: string; branch?: string; baseSha?: string }) {
  return { id: agent.id, workspaceId: agent.workspaceId, kindId: agent.kindId, cwd: agent.cwd, worktreePath: workspace?.path ?? agent.worktreePath, worktreeBranch: workspace?.branch ?? agent.worktreeBranch, baseSha: workspace ? workspace.baseSha : agent.baseSha, createdAt: agent.createdAt }
}

async function createWorkspace(req: WorkspaceCreateRequest, clientId: string, prompt?: string, owner?: string, scriptChat?: ScriptChat) {
  const references = parseReferences(req.references)
  const state = await loadState()
  const project = state.projects.find((p) => p.id === req.projectId)
  if (!project) throw new Error('Project not found')
  if (!(await repoRoot(project.rootPath))) throw new Error('Worktrees require a Git repository')
  const setup = await prepareScript('setup', project.rootPath, req.name, getConfig().shell || defaultShell(), clientId, scriptChat)
  if (!(await loadState()).projects.some((p) => p.id === project.id)) throw new Error('Project removed')
  const wt = await createWorktree(project.rootPath, 'workspace', req.name, req.baseBranch)
  const workspace = {
    id: randomUUID(), projectId: project.id, name: wt.name, kind: 'worktree' as const,
    path: wt.path, branch: wt.branch, baseSha: wt.baseSha, createdAt: Date.now(),
    ...(owner ? { chatOwner: owner } : {}), ...(references.length ? { references } : {})
  }
  let setupError: string | undefined
  try { await setup(wt.path) } catch (error) {
    setupError = error instanceof Error ? error.message : 'Setup stopped. Workspace kept.'
  }
  const latest = await loadState()
  if (!latest.projects.some((p) => p.id === project.id)) throw new Error('Project removed. Worktree kept on disk.')
  saveState({ ...latest, workspaces: [...latest.workspaces, workspace] })
  if (setupError || scriptChat?.signal.aborted) return { workspace, launchError: setupError || 'Setup cancelled. Workspace kept.' }
  if (owner) {
    return { workspace, agent: { id: randomUUID(), workspaceId: workspace.id, cwd: workspace.path, kindId: req.kindId } }
  }
  try {
    const agent = await spawnAgent({ kindId: req.kindId, cwd: workspace.path, workspaceId: workspace.id }, clientId, prompt)
    const next = await loadState()
    saveState({ ...next, agents: [...next.agents, toSessionAgent(agent, workspace)] })
    return { workspace, agent }
  } catch (err) {
    return { workspace, launchError: err instanceof Error ? err.message : String(err) }
  }
}

async function teardown(path: string, clientId: string): Promise<void> {
  const root = await projectRootOf(path)
  if (resolve(root) === resolve(path)) return
  const run = await prepareScript('teardown', root, basename(path), getConfig().shell || defaultShell(), clientId)
  await run(path)
}

let service: ChatService | undefined

// Only the host's local renderer has the authoritative xterm buffers.
// Attaching another PTY client would take over terminal replies.
const terminalReads = new Map<string, (snapshot: TerminalSnapshot | null) => void>()
export function readTerminal(agent: SessionAgent, signal: AbortSignal): Promise<TerminalSnapshot> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const cancel = () => finish(null)
    const timer = setTimeout(cancel, 4000)
    function finish(snapshot: TerminalSnapshot | null) {
      terminalReads.delete(id)
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (snapshot) resolve(snapshot)
      else reject(new Error(signal.aborted ? 'Stopped' : 'Terminal screen unavailable on the host'))
    }
    terminalReads.set(id, finish)
    signal.addEventListener('abort', cancel, { once: true })
    post(DESKTOP, 'chat:readTerminal', { id, agentId: agent.id })
  })
}

export async function machineOverview() {
  return overview(await loadState(), service?.pending(), describeWorker, getBrowser().workspaceIds())
}

function chat(): ChatService {
  service ??= new ChatService(
    join(app.getPath('userData'), isDevelopmentRuntime() ? 'chats.dev' : 'chats'),
    join(homedir(), '.vide', isDevelopmentRuntime() ? 'orchestrator-dev' : 'orchestrator'),
    {
      state: loadState,
      saveReferences: (workspace, references) => {
        saveWorkspaceReferences(workspace, references)
        broadcast('state:changed', null)
      },
      kinds: () => getConfig().agentKinds,
      readTarget: terminalReadTarget,
      history: (agent, id, cursor, signal) => agent.kindId === 'claude'
        ? readClaudeTerminal(agent, id, cursor, signal)
        : readCodexHistory(agent.cwd, id, cursor, signal),
      terminal: readTerminal,
      describe: describeWorker,
      send: sendWorkerMessage,
      transfer: async (agent, scope, threadId) => {
        const cfg = getConfig()
        if (!cfg.agentKinds.some((k) => k.id === 'codex' && acceptsPrompt(k))) throw new Error('Switching requires the built-in Codex command')
        let result
        if (threadId) {
          await readConversation(agent.cwd, threadId)
          await resumeCodexPty(agent, threadId, cfg.shell || defaultShell())
          result = { threadId }
        } else result = await takeIdleCodex(agent, readConversation)
        const state = await loadState()
        const workspace = state.workspaces.find((w) => w.id === agent.workspaceId)
        const agents = state.agents.filter((a) => a.id !== agent.id)
        if (threadId) agents.push({ ...agent, worktreePath: workspace?.kind === 'worktree' ? workspace.path : undefined, worktreeBranch: workspace?.branch, baseSha: workspace?.baseSha })
        const workspaces = threadId ? state.workspaces : state.workspaces.map((w) =>
          w.id === agent.workspaceId && !w.chatOwner ? { ...w, chatOwner: scope } : w)
        saveState({ ...state, agents, workspaces })
        broadcast('state:changed', null)
        return result
      },
      start: async (req, prompt, owner, scriptChat) => {
        const result = await createWorkspace(req, DESKTOP, prompt, owner, scriptChat)
        broadcast('state:changed', null)
        return result
      }
    },
    (event) => { broadcast('chat:changed', event); notifyChat(event) },
    codexProvider
  )
  return service
}

let chatTimer: NodeJS.Timeout | undefined
export function startChats(): void {
  const instance = chat()
  void instance.restore().catch(console.error)
  chatTimer = setInterval(() => { void instance.tick().catch(console.error) }, 2000)
}

export function stopChats(): void {
  clearInterval(chatTimer)
  service?.close()
}

export function createHandlers(win: BrowserWindow): Record<string, Handler> {
  return {
    'script:decide': (p, clientId) => decideScript(clientId, p.id, p.value),
    'chat:models': () => chat().provider.models(),
    'chat:pending': () => chat().pending(),
    'chat:workers': () => chat().workerTabs(),
    'chat:workerHistory': (p) => chat().workerHistory(p.scope, p.agentId, p.before),
    'chat:get': (p) => chat().get(p.scope),
    'chat:send': (p) => chat().send(p.scope, p.text, p.settings, p.attachments, p.mode),
    'chat:queue': (p) => chat().queueAction(p.scope, p.id, p.action),
    'chat:switch': (p) => chat().switchMode(p.scope, p.agentId, p.destination),
    'chat:workerSend': (p) => chat().workerSend(p.scope, p.agentId, p.text),
    'chat:stop': (p) => chat().stop(p.scope, p.agentId),
    'chat:reset': (p) => chat().reset(p.scope),
    'chat:refreshTools': (p) => chat().refreshTools(p.scope),
    'chat:decide': (p) => chat().decide(p.scope, p.id, p.allow),
    'browser:snapshot': () => getBrowser().snapshot(),
    'browser:open': (p) => getBrowser().open(p.workspaceId, p.url),
    'browser:select': (p) => getBrowser().select(p.workspaceId, p.tabId),
    'browser:close': (p) => getBrowser().close(p.workspaceId, p.tabId),
    'browser:command': (p) => getBrowser().command(p.workspaceId, p.tabId, p.action, p.value),
    'browser:layout': (p) => {
      if (!['x', 'y', 'width', 'height'].every((key) => Number.isFinite(p[key]))) throw new Error('Invalid browser bounds')
      getBrowser().setLayout(p)
    },
    'config:get': (_, clientId) => configFor(getConfig(), clientId),
    'config:reload': (_, clientId) => configFor(reloadConfig(), clientId),
    'config:save': (config: Config, clientId) => {
      saveConfig({ ...configFor(config, clientId), relayUrl: getConfig().relayUrl })
      const next = reloadConfig()
      return configFor(next, clientId)
    },
    'config:open': () => {
      shell.openPath(configPath())
    },
    'agent:spawn': async (req: SpawnRequest, clientId) => {
      const agent = await spawnAgent(req, clientId)
      const state = await loadState()
      saveState({ ...state, agents: [...state.agents, toSessionAgent(agent)] })
      return agent
    },
    'agent:attach': async (req: AttachRequest, clientId) => {
      const cfg = getConfig()
      const kind = cfg.agentKinds.find((k) => k.id === req.kindId)
      if (!kind) throw new Error(`unknown agent kind: ${req.kindId}`)
      const sName = sessionName(req.id, kind.id, req.cwd)
      // Finish the git probes before subscribing to exit events. A resume
      // command can fail immediately, before the renderer has added its tab.
      const [root, projectRoot] = await Promise.all([repoRoot(req.cwd), projectRootOf(req.cwd)])
      const attached = await attachPty(clientId, req.id, kind.id, req.cwd).catch((error) => {
        if (!canResume(req.id, kind)) throw error
        console.error('[vide/resume] Could not attach', sName, error)
        return false
      })
      if (!attached && !canResume(req.id, kind)) {
        const state = await loadState()
        if (state.agents.some((a) => a.id === req.id)) saveState({ ...state, agents: state.agents.filter((a) => a.id !== req.id) })
        return null
      }
      return {
        id: req.id,
        resumeFailed: !attached,
        workspaceId: req.workspaceId ?? '',
        kindId: kind.id,
        title: sName,
        sessionName: sName,
        cwd: req.cwd,
        repoRoot: root,
        projectRoot,
        worktreePath: req.worktreePath,
        worktreeBranch: req.worktreeBranch,
        baseSha: req.baseSha,
        createdAt: req.createdAt
      }
    },
    'session:load': () => loadSession(),
    'session:save': (agents: SessionAgent[]) => updateAgents(agents),
    'state:load': () => loadState(),
    'project:add': async (req: ProjectAddRequest) => {
      const path = resolve(req.path.replace(/^~(?=$|\/)/, homedir()))
      if (!(await stat(path)).isDirectory()) throw new Error('Choose a project folder')
      const rootPath = await projectRootOf(path)
      const state = await loadState()
      const existing = state.projects.find((p) => p.rootPath === rootPath)
      if (existing) {
        const workspace = state.workspaces.find((w) => w.projectId === existing.id && w.kind === 'main')
        if (!workspace) throw new Error('Project is missing its Main workspace')
        return { project: existing, workspace }
      }
      const now = Date.now()
      const project = { id: randomUUID(), name: basename(rootPath) || rootPath, rootPath, createdAt: now, lastOpenedAt: now }
      const workspace = { id: randomUUID(), projectId: project.id, name: 'Main', kind: 'main' as const, path: rootPath, createdAt: now }
      saveState({ ...state, projects: [...state.projects, project], workspaces: [...state.workspaces, workspace] })
      return { project, workspace }
    },
    'project:remove': async (p: { projectId: string }) => {
      const state = await loadState()
      const workspaceIds = new Set(state.workspaces.filter((w) => w.projectId === p.projectId).map((w) => w.id))
      if (state.workspaces.some((w) => w.projectId === p.projectId && w.kind === 'worktree')) throw new Error('Delete isolated workspaces first')
      if (state.agents.some((a) => a.workspaceId && workspaceIds.has(a.workspaceId))) throw new Error('Close project terminals first')
      service?.stop(p.projectId)
      for (const id of workspaceIds) removeBrowserWorkspace(id)
      saveState({ ...state, projects: state.projects.filter((x) => x.id !== p.projectId), workspaces: state.workspaces.filter((w) => w.projectId !== p.projectId) })
    },
    'workspace:create': createWorkspace,
    'workspace:adopt': async (req: WorkspaceAdoptRequest, clientId) => {
      const state = await loadState()
      const project = state.projects.find((p) => p.id === req.projectId)
      if (!project) throw new Error('Project not found')
      if (!(await repoRoot(project.rootPath))) throw new Error('Worktrees require a Git repository')
      const active = new Set(state.agents.map((a) => a.workspaceId))
      const livePaths = state.workspaces.filter((w) => w.kind === 'worktree' && (w.chatOwner || active.has(w.id))).map((w) => w.path)
      const orphan = (await orphanWorktrees(project.rootPath, livePaths)).find((w) => w.path === req.path)
      if (!orphan) throw new Error('Worktree is already managed or is not a Vide worktree')
      const latest = await loadState()
      if (!latest.projects.some((p) => p.id === project.id)) throw new Error('Project not found')
      const existing = latest.workspaces.find((w) => w.path === orphan.path)
      const workspace = existing ?? { id: randomUUID(), projectId: project.id, name: orphan.path.split('/').pop() || orphan.branch, kind: 'worktree' as const, path: orphan.path, branch: orphan.branch, createdAt: Date.now() }
      if (!existing) saveState({ ...latest, workspaces: [...latest.workspaces, workspace] })
      try {
        const agent = await spawnAgent({ kindId: req.kindId, cwd: workspace.path, workspaceId: workspace.id }, clientId)
        const next = await loadState()
        saveState({ ...next, agents: [...next.agents, toSessionAgent(agent, workspace)] })
        return { workspace, agent }
      } catch (err) {
        return { workspace, launchError: err instanceof Error ? err.message : String(err) }
      }
    },
    'workspace:delete': async (req: WorkspaceDeleteRequest, clientId) => {
      const state = await loadState()
      const workspace = state.workspaces.find((w) => w.id === req.workspaceId)
      if (!workspace) throw new Error('Workspace not found')
      if (workspace.kind === 'main') throw new Error('The Main workspace cannot be deleted')
      if (service?.busy(workspace.id)) throw new Error('Stop the chat worker before deleting its workspace')
      const info = await worktreeStatus(workspace.path, workspace.baseSha)
      if ((info.dirty || info.hasOwnCommits) && !req.force) throw new Error('Workspace has changes or commits; force confirmation required')
      await teardown(workspace.path, clientId)
      const current = await loadState()
      if (!current.workspaces.some((w) => w.id === workspace.id) || service?.busy(workspace.id)) throw new Error('Workspace changed during teardown')
      const after = await worktreeStatus(workspace.path, workspace.baseSha)
      if ((after.dirty || after.hasOwnCommits) && !req.force) throw new Error('Workspace changed during teardown. Review before deleting.')
      const owned = current.agents.filter((a) => a.workspaceId === workspace.id)
      for (const agent of owned) await killPty(agent.id)
      const result = await removeWorktree({ path: workspace.path, branch: workspace.branch, force: after.dirty, deleteBranch: req.deleteBranch })
      removeBrowserWorkspace(workspace.id)
      const latest = await loadState()
      saveState({ ...latest, workspaces: latest.workspaces.filter((w) => w.id !== workspace.id), agents: latest.agents.filter((a) => a.workspaceId !== workspace.id) })
      return result
    },
    'recent:load': () => loadRecent(),
    'recent:save': (dirs: RecentDir[]) => saveRecent(dirs),
    'agent:worktreeStatus': (p: { path: string; baseSha?: string }) => worktreeStatus(p.path, p.baseSha),
    'agent:kill': async (req: KillRequest, clientId) => {
      if (req.worktree) await teardown(req.worktree.path, clientId)
      await killPty(req.agentId)
      const state = await loadState()
      saveState({ ...state, agents: state.agents.filter((a) => a.id !== req.agentId) })
      if (req.worktree) return removeWorktree(req.worktree)
      return { branchKept: false }
    },
    'git:orphanWorktrees': (p: { cwd: string; livePaths: string[] }) => loadState().then((state) =>
      orphanWorktrees(p.cwd, [...p.livePaths, ...state.workspaces.filter((w) => w.chatOwner).map((w) => w.path)])),
    'git:deleteOrphan': async (p: { path: string }, clientId) => {
      if ((await loadState()).workspaces.some((w) => w.path === p.path && service?.busy(w.id))) throw new Error('Stop the chat worker first')
      await teardown(p.path, clientId)
      await removeWorktree({ path: p.path, force: true, deleteBranch: false })
      const state = await loadState()
      saveState({ ...state, workspaces: state.workspaces.filter((w) => w.path !== p.path) })
    },
    'diff:get': async (p: { cwd: string; ref?: string; full?: boolean; allChanges?: boolean }) => {
      const base = p.allChanges ? (await loadState()).workspaces.find((w) => w.path === p.cwd)?.baseSha : undefined
      return getDiff(p.cwd, p.ref, p.full, p.allChanges, base)
    },
    'diff:statusHash': (p: { cwd: string }) => statusHash(p.cwd),
    'git:log': (p: { cwd: string; skip?: number }) => gitLog(p.cwd, p.skip),
    'git:summary': (p: { cwd: string }) => gitSummary(p.cwd),
    'git:repoRoot': (p: { cwd: string }) => repoRoot(p.cwd),
    'git:branches': (p: { cwd: string }) => listBranches(p.cwd),
    'git:worktreeBranches': (p: { cwd: string }) => listWorktreeBranches(p.cwd),
    'git:checkout': (p: { cwd: string; branch: string }) => checkoutBranch(p.cwd, p.branch),
    'ports:list': () => listLocalServers(),
    'ports:kill': (p: { pid: number; force: boolean }) => killLocalServer(p.pid, p.force),
    'open:ide': (p: { path: string }) => openInIde(p.path),
    'open:ideFile': (p: { url: string; location?: string }) => openFileInIde(p.url, p.location),
    'open:external': (p: { url: string }) => shell.openExternal(p.url),
    'files:urls': (p: { cwd: string; paths: string[] }) => Promise.all(p.paths.slice(0, 20).map((path) => localFileUrl(p.cwd, path))),
    'dialog:pickDirectory': async () => {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    'clipboard:readText': () => clipboard.readText(),
    'web:info': () => webInfo(),
    'web:enroll': (p: { url: string }) => enrollDesktop(p.url),
    'web:leave': () => leaveRelay()
  }
}

export const senders: Record<string, (arg: any, clientId: string) => void> = {
  'pty:input': (p: { agentId: string; data: string }, clientId) => writePty(clientId, p.agentId, p.data),
  'pty:resize': (p: { agentId: string; cols: number; rows: number }, clientId) => resizePty(clientId, p.agentId, p.cols, p.rows),
  'pty:view': (p: { agentId: string | null; replay?: boolean }, clientId) => viewPty(clientId, p.agentId, p.replay === true)
}

export async function runHandler(handlers: Record<string, Handler>, channel: string, arg: unknown, clientId: string): Promise<unknown> {
  const handler = handlers[channel]
  if (!handler) throw new Error(`unknown channel: ${channel}`)
  const result = await handler(arg, clientId)
  const event = MUTATIONS[channel]
  if (event) broadcast(event, null, clientId)
  return result
}

export function wireIpc(win: BrowserWindow): Record<string, Handler> {
  const handlers = createHandlers(win)
  ipcMain.on('chat:terminalResult', (e, { id, snapshot }) => {
    if (e.sender === win.webContents) terminalReads.get(id)?.(snapshot)
  })
  for (const channel of Object.keys(handlers)) {
    ipcMain.handle(channel, (e, arg) => { if (e.sender !== win.webContents) throw new Error('Invalid IPC sender'); return runHandler(handlers, channel, arg, DESKTOP) })
  }
  for (const [channel, sender] of Object.entries(senders)) {
    ipcMain.on(channel, (e, arg) => { if (e.sender === win.webContents) sender(arg, DESKTOP) })
  }
  return handlers
}
