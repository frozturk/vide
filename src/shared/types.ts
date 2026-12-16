export type AgentStatus = 'busy' | 'waiting' | 'idle' | 'exited'

export interface AgentKind {
  id: string
  name: string
  command: string
  color: string
}

export interface Agent {
  id: string
  resumeFailed?: boolean
  workspaceId: string
  kindId: string
  title: string
  sessionName: string
  cwd: string
  repoRoot: string | null
  projectRoot: string
  worktreePath?: string
  worktreeBranch?: string
  baseSha?: string
  createdAt: number
}

export interface SessionAgent {
  id: string
  workspaceId?: string
  kindId: string
  cwd: string
  worktreePath?: string
  worktreeBranch?: string
  baseSha?: string
  title?: string
  createdAt?: number
}

export interface Project {
  id: string
  name: string
  rootPath: string
  createdAt: number
  lastOpenedAt: number
}

export interface TaskReference {
  provider: string
  type?: 'issue' | 'pr' | 'other'
  id: string
  url: string
  title: string
}

export interface Workspace {
  id: string
  projectId: string
  name: string
  chatOwner?: string
  references?: TaskReference[]
  kind: 'main' | 'worktree'
  path: string
  branch?: string
  baseSha?: string
  createdAt: number
}

export interface PersistedState {
  version: 2
  projects: Project[]
  workspaces: Workspace[]
  agents: SessionAgent[]
}

export interface RecentDir {
  path: string
  lastUsed: number
}

export interface Config {
  agentKinds: AgentKind[]
  worktreeBase: string
  shell?: string
  relayUrl?: string
  hideClaudeInputBox?: boolean
}

export interface WebInfo {
  state: 'disconnected' | 'loading' | 'pending' | 'connecting' | 'online' | 'error' | 'revoked'
  base?: string
  id?: string
  code?: string
  error?: string
}

export interface SpawnRequest {
  kindId: string
  cwd: string
  workspaceId?: string
  worktreeName?: string
  baseBranch?: string
  adoptWorktreePath?: string
}

export interface AttachRequest {
  id: string
  workspaceId?: string
  kindId: string
  cwd: string
  worktreePath?: string
  worktreeBranch?: string
  baseSha?: string
  createdAt: number
}

export interface ProjectAddRequest {
  path: string
}

export interface WorkspaceCreateRequest {
  projectId: string
  name: string
  kindId: string
  baseBranch?: string
  references?: TaskReference[]
}

export interface WorkspaceAdoptRequest {
  projectId: string
  path: string
  kindId: string
}

export interface WorkspaceDeleteRequest {
  workspaceId: string
  force: boolean
  deleteBranch: boolean
}

export interface WorktreeStatus {
  dirty: boolean
  hasOwnCommits: boolean
}

export interface GitSummary {
  branch: string | null
  dirty: boolean
  ahead: number
  behind: number
  modified: number
  staged: number
  untracked: number
}

export interface LocalServer {
  pid: number
  command: string
  args: string
  cwd: string | null
  startedAt: number | null
  ports: { host: string; port: number }[]
}

export interface KillRequest {
  agentId: string
  worktree?: {
    path: string
    branch: string
    force: boolean
    deleteBranch: boolean
  }
}

export interface OrphanWorktree {
  path: string
  branch: string
}

export type DiffFileStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'

export interface DiffFile {
  path: string
  status: DiffFileStatus
  hunks: string
}

export type DiffResult =
  | { kind: 'no-repo' }
  | { kind: 'error'; message: string }
  | { kind: 'ok'; files: DiffFile[]; truncated: number }

export interface GitCommit {
  sha: string
  short: string
  author: string
  date: string
  subject: string
}

export interface WorktreeBranch {
  ref: string
  name: string
}

export interface BrowserTab {
  id: string
  workspaceId: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error: string | null
  viewport: { width: number; height: number } | null
}
export interface BrowserSnapshot { tabs: BrowserTab[]; active: Record<string, string> }
export interface BrowserLayout { workspaceId: string | null; visible: boolean; x: number; y: number; width: number; height: number }

export interface TerminalSnapshot {
  lines: string[]
  clipped: boolean
}

export interface VideApi {
  onTerminalSnapshot?(cb: (agentId: string) => Promise<TerminalSnapshot | null>): () => void
  onScriptPrompt(cb: (event: { id: string; card?: import('./chat').ChatApproval }) => void): () => void
  scriptDecide(id: string, value: string | boolean): Promise<void>
  chatModels(): Promise<import('./chat').ChatModel[]>
  chatPushInfo(): Promise<{ publicKey: string; enabled: boolean }>
  chatPushSet(subscription: { endpoint?: string; keys?: Record<string, string> } | null): Promise<void>
  chatPending(): Promise<Record<string, number>>
  chatWorkers(): Promise<import('./chat').WorkerTab[]>
  chatWorkerHistory(scope: string, agentId: string, before?: string): Promise<import('./chat').WorkerPage>
  chatGet(scope: string): Promise<import('./chat').ChatSnapshot>
  chatSend(scope: string, text: string, settings?: import('./chat').ChatSettings, attachments?: import('./chat').Attachment[], mode?: 'queue' | 'steer'): Promise<void>
  chatQueue(scope: string, id: string, action: 'remove' | 'steer' | 'send'): Promise<void>
  chatStop(scope: string, agentId?: string): Promise<void>
  chatSwitch(scope: string, agentId: string, destination: 'chat' | 'terminal'): Promise<string>
  chatWorkerSend(scope: string, agentId: string, text: string): Promise<void>
  chatReset(scope: string): Promise<void>
  chatRefreshTools(scope: string): Promise<void>
  chatDecide(scope: string, id: string, allow: boolean | string): Promise<void>
  onChatChanged(cb: (update: import('./chat').ChatUpdate) => void): () => void

  browserSnapshot(): Promise<BrowserSnapshot>
  browserOpen(workspaceId: string, url?: string): Promise<BrowserTab>
  browserSelect(workspaceId: string, tabId: string): Promise<void>
  browserClose(workspaceId: string, tabId: string): Promise<void>
  browserCommand(workspaceId: string, tabId: string, action: string, value?: string): Promise<unknown>
  browserLayout(layout: BrowserLayout): Promise<void>
  onBrowserState(cb: (state: BrowserSnapshot) => void): () => void
  onBrowserShortcut(cb: (chord: import('./chords').ChordId | import('./browser-shortcuts').BrowserShortcut) => void): () => void

  configGet(): Promise<Config>
  configReload(): Promise<Config>
  configSave(config: Config): Promise<Config>
  configOpen(): Promise<void>
  sessionLoad(): Promise<SessionAgent[]>
  sessionSave(agents: SessionAgent[]): Promise<void>
  stateLoad(): Promise<PersistedState>
  projectAdd(req: ProjectAddRequest): Promise<{ project: Project; workspace: Workspace }>
  projectRemove(projectId: string): Promise<void>
  workspaceCreate(req: WorkspaceCreateRequest): Promise<{ workspace: Workspace; agent?: Agent; launchError?: string }>
  workspaceAdopt(req: WorkspaceAdoptRequest): Promise<{ workspace: Workspace; agent?: Agent; launchError?: string }>
  workspaceDelete(req: WorkspaceDeleteRequest): Promise<{ branchKept: boolean }>
  recentDirsLoad(): Promise<RecentDir[]>
  recentDirsSave(dirs: RecentDir[]): Promise<void>
  agentSpawn(req: SpawnRequest): Promise<Agent>
  agentAttach(req: AttachRequest): Promise<Agent | null>
  terminalSpawn(req: SpawnRequest): Promise<Agent>
  terminalAttach(req: AttachRequest): Promise<Agent | null>
  worktreeStatus(path: string, baseSha?: string): Promise<WorktreeStatus>
  agentKill(req: KillRequest): Promise<{ branchKept: boolean }>
  terminalKill(agentId: string): Promise<void>
  orphanWorktrees(cwd: string, livePaths: string[]): Promise<OrphanWorktree[]>
  deleteOrphanWorktree(path: string): Promise<void>
  diffGet(cwd: string, ref?: string, full?: boolean, allChanges?: boolean): Promise<DiffResult>
  diffStatusHash(cwd: string): Promise<string>
  gitLog(cwd: string, skip?: number): Promise<GitCommit[]>
  gitSummary(cwd: string): Promise<GitSummary>
  gitRepoRoot(cwd: string): Promise<string | null>
  gitBranches(cwd: string): Promise<string[]>
  gitWorktreeBranches(cwd: string): Promise<WorktreeBranch[]>
  gitCheckout(cwd: string, branch: string): Promise<{ ok: boolean; error?: string }>
  localServers(): Promise<LocalServer[]>
  localServerKill(pid: number, force: boolean): Promise<void>
  openInIde(path: string): Promise<void>
  openFileInIde(fileUrl: string, location?: string): Promise<void>
  openExternal(url: string): Promise<void>
  fileUrls(cwd: string, paths: string[]): Promise<(string | null)[]>
  pickDirectory(): Promise<string | null>
  clipboardReadText(): Promise<string>
  ptyInput(agentId: string, data: string): void
  ptyResize(agentId: string, cols: number, rows: number): void
  ptyView(agentId: string | null, replay?: boolean): void
  onPtyData(cb: (p: { agentId: string; data: string | Uint8Array }) => void): () => void
  onPtyExit(cb: (p: { agentId: string; exitCode: number; resumable?: boolean }) => void): () => void
  onPtyTitle(cb: (p: { agentId: string; title: string }) => void): () => void
  onPtyState(cb: (p: { agentId: string; state: AgentStatus; activity: string | null }) => void): () => void
  onPtyReply(cb: (p: { agentId: string; text: string; at: number }) => void): () => void
  onStateChanged(cb: () => void): () => void
  onConfigChanged(cb: () => void): () => void
  webInfo(): Promise<WebInfo>
  webEnroll(url: string): Promise<WebInfo>
  webLeave(): Promise<WebInfo>
}
