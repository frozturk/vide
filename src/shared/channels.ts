import type { VideApi } from './types'
import type { Attachment, ChatSettings } from './chat'

type Mutation = 'state:changed' | 'config:changed'
type Method = keyof VideApi
type Input<M extends Method> = Parameters<NonNullable<VideApi[M]>>[0]

function command<M extends Method, P = Input<M>>(method: M, access?: 'local' | Mutation) {
  return {
    method,
    local: access === 'local',
    event: access === 'local' ? undefined : access,
    input: undefined as P
  }
}

function request<P>() {
  return <M extends Method>(method: M, access?: 'local' | Mutation) => command<M, P>(method, access)
}

// Method names bind each wire channel to its public result. Single-argument
// requests reuse the API input unless the wire format wraps named arguments.
export const channels = {
  'script:decide': request<{ id: string; value: string | boolean }>()('scriptDecide'),
  'chat:models': command('chatModels'),
  'chat:pending': command('chatPending'),
  'chat:workers': command('chatWorkers'),
  'chat:workerHistory': request<{ scope: string; agentId: string; before?: string }>()('chatWorkerHistory'),
  'chat:get': request<{ scope: string }>()('chatGet'),
  'chat:send': request<{ scope: string; text: string; settings?: ChatSettings; attachments?: Attachment[]; mode?: 'queue' | 'steer' }>()('chatSend'),
  'chat:queue': request<{ scope: string; id: string; action: 'remove' | 'steer' | 'send' }>()('chatQueue'),
  'chat:switch': request<{ scope: string; agentId: string; destination: 'chat' | 'terminal' }>()('chatSwitch'),
  'chat:workerSend': request<{ scope: string; agentId: string; text: string }>()('chatWorkerSend'),
  'chat:stop': request<{ scope: string; agentId?: string }>()('chatStop'),
  'chat:reset': request<{ scope: string }>()('chatReset'),
  'chat:decide': request<{ scope: string; id: string; allow: boolean | string }>()('chatDecide'),
  'browser:snapshot': command('browserSnapshot', 'local'),
  'browser:open': request<{ workspaceId: string; url?: string }>()('browserOpen', 'local'),
  'browser:select': request<{ workspaceId: string; tabId: string }>()('browserSelect', 'local'),
  'browser:close': request<{ workspaceId: string; tabId: string }>()('browserClose', 'local'),
  'browser:command': request<{ workspaceId: string; tabId: string; action: string; value?: string }>()('browserCommand', 'local'),
  'browser:layout': command('browserLayout', 'local'),
  'config:get': command('configGet'),
  'config:reload': command('configReload'),
  'config:save': command('configSave', 'config:changed'),
  'config:open': command('configOpen', 'local'),
  'terminal:spawn': command('terminalSpawn', 'state:changed'),
  'terminal:attach': command('terminalAttach'),
  'terminal:kill': request<{ agentId: string }>()('terminalKill', 'state:changed'),
  'git:worktreeStatus': request<{ path: string; baseSha?: string }>()('worktreeStatus'),
  'state:load': command('stateLoad'),
  'project:add': command('projectAdd', 'state:changed'),
  'project:remove': request<{ projectId: string }>()('projectRemove', 'state:changed'),
  'workspace:create': command('workspaceCreate', 'state:changed'),
  'workspace:adopt': command('workspaceAdopt', 'state:changed'),
  'workspace:delete': command('workspaceDelete', 'state:changed'),
  'recent:load': command('recentDirsLoad'),
  'recent:save': command('recentDirsSave'),
  'git:orphanWorktrees': request<{ cwd: string }>()('orphanWorktrees'),
  'git:deleteOrphan': request<{ path: string }>()('deleteOrphanWorktree', 'state:changed'),
  'diff:get': request<{ cwd: string; ref?: string; full?: boolean; allChanges?: boolean }>()('diffGet'),
  'diff:statusHash': request<{ cwd: string }>()('diffStatusHash'),
  'git:log': request<{ cwd: string; skip?: number }>()('gitLog'),
  'git:summary': request<{ cwd: string }>()('gitSummary'),
  'git:repoRoot': request<{ cwd: string }>()('gitRepoRoot'),
  'git:branches': request<{ cwd: string }>()('gitBranches'),
  'git:worktreeBranches': request<{ cwd: string }>()('gitWorktreeBranches'),
  'git:checkout': request<{ cwd: string; branch: string }>()('gitCheckout'),
  'ports:list': command('localServers'),
  'ports:kill': request<{ pid: number; force: boolean }>()('localServerKill'),
  'open:ide': request<{ path: string }>()('openInIde', 'local'),
  'open:ideFile': request<{ url: string; location?: string }>()('openFileInIde', 'local'),
  'open:external': request<{ url: string }>()('openExternal', 'local'),
  'files:urls': request<{ cwd: string; paths: string[] }>()('fileUrls'),
  'dialog:pickDirectory': command('pickDirectory', 'local'),
  'clipboard:readText': command('clipboardReadText', 'local'),
  'web:info': command('webInfo', 'local'),
  'web:enroll': request<{ url: string }>()('webEnroll', 'local'),
  'web:leave': command('webLeave', 'local')
}

type Requests = typeof channels & {
  'chat:pushInfo': { method: 'chatPushInfo'; input: undefined }
  'chat:pushSet': { method: 'chatPushSet'; input: Input<'chatPushSet'> }
}
export type Channel = keyof typeof channels
type Result<K extends keyof Requests> = Awaited<ReturnType<VideApi[Requests[K]['method']]>>
export type Handlers = {
  [K in Channel]: (arg: Requests[K]['input'], client: string) => Result<K> | Promise<Result<K>>
}
export type Invoke = <K extends keyof Requests>(channel: K, ...args: Requests[K]['input'] extends undefined
  ? [arg?: undefined] : [arg: Requests[K]['input']]) => Promise<Result<K>>

export interface Sends {
  'pty:input': { agentId: string; data: string }
  'pty:resize': { agentId: string; cols: number; rows: number }
  'pty:view': { agentId: string | null; replay?: boolean }
}
export type Send = <K extends keyof Sends>(channel: K, arg: Sends[K]) => void
type Events = {
  'script:prompt': 'onScriptPrompt'
  'chat:changed': 'onChatChanged'
  'browser:state': 'onBrowserState'
  'browser:shortcut': 'onBrowserShortcut'
  'pty:data': 'onPtyData'
  'pty:exit': 'onPtyExit'
  'pty:title': 'onPtyTitle'
  'pty:state': 'onPtyState'
  'pty:reply': 'onPtyReply'
  'state:changed': 'onStateChanged'
  'config:changed': 'onConfigChanged'
}
export type Subscribe = <K extends keyof Events>(channel: K, cb: (payload: Parameters<Input<Events[K]>>[0]) => void) => () => void
