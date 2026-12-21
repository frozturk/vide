import { FILE_CHUNK_BYTES, MAX_FILE_BYTES, MAX_SHARES } from './fileShares'
import { z } from 'zod'
import type { VideApi } from './types'
import * as schema from './contracts'

type Mutation = 'state:changed' | 'config:changed'
type Method = keyof VideApi
type Input<M extends Method> = Parameters<NonNullable<VideApi[M]>>[0]
type Output<M extends Method> = Awaited<ReturnType<NonNullable<VideApi[M]>>>
type Parser<T> = { parse(raw: unknown): T }

const text = z.string()
const bool = z.boolean()
const num = z.number()
const empty = z.undefined()
const obj = z.strictObject
const cwd = obj({ cwd: text })
const path = obj({ path: text })
const url = obj({ url: text })
const scope = obj({ scope: text })
const browserTab = obj({ workspaceId: text, tabId: text })
const decision = z.union([text, bool])

function command<M extends Method, P>(method: M, input: Parser<P>, output: Parser<Output<M>>, event?: Mutation) {
  return { method, input, output, event, local: false }
}

// Desktop-only calls can never produce a remote reply.
function local<M extends Method, P>(method: M, input: Parser<P>) {
  return { ...command(method, input, z.never()), local: true }
}

export const channels = {
  'script:decide': command('scriptDecide', obj({ id: text, value: decision }), empty),
  'chat:models': command('chatModels', empty, obj({ id: text, name: text, efforts: text.array() }).array()),
  'chat:pending': command('chatPending', empty, z.record(text, num)),
  'chat:workerHistory': command(
    'chatWorkerHistory',
    obj({ scope: text, agentId: text, before: text.optional() }),
    obj({
      events: obj({ kind: text, text }).array(),
      nextBefore: text.optional(),
      preview: bool
    })
  ),
  'chat:get': command('chatGet', scope, schema.snapshot),
  'chat:send': command(
    'chatSend',
    obj({
      scope: text,
      text,
      settings: schema.settings.optional(),
      attachments: schema.attachment.array().optional(),
      mode: z.enum(['queue', 'steer']).optional()
    }),
    empty
  ),
  'chat:queue': command(
    'chatQueue',
    obj({ scope: text, id: text, action: z.enum(['remove', 'steer', 'send']) }),
    empty
  ),
  'chat:switch': command(
    'chatSwitch',
    obj({ scope: text, agentId: text, destination: z.enum(['chat', 'terminal']) }),
    text
  ),
  'chat:workerSend': command('chatWorkerSend', obj({ scope: text, agentId: text, text }), empty),
  'chat:stop': command('chatStop', obj({ scope: text, agentId: text.optional() }), empty),
  'chat:reset': command('chatReset', scope, empty),
  'chat:decide': command('chatDecide', obj({ scope: text, id: text, allow: decision }), empty),
  'browser:snapshot': local('browserSnapshot', empty),
  'browser:downloads': local('browserDownloads', obj({ workspaceId: text })),
  'browser:download': local(
    'browserDownload',
    obj({
      workspaceId: text,
      action: z.enum(['cancel', 'open', 'show', 'clear']),
      id: z.uuid().optional()
    })
  ),
  'browser:open': local('browserOpen', obj({ workspaceId: text, url: text.optional() })),
  'browser:select': local('browserSelect', browserTab),
  'browser:close': local('browserClose', browserTab),
  'browser:command': local('browserCommand', browserTab.extend({ action: text, value: text.optional() })),
  'browser:layout': local(
    'browserLayout',
    obj({ workspaceId: text.nullable(), visible: bool, x: num, y: num, width: num, height: num })
  ),
  'config:get': command('configGet', empty, schema.config),
  'config:reload': command('configReload', empty, schema.config, 'config:changed'),
  'config:save': command(
    'configSave',
    obj({ config: schema.config, expected: schema.config }),
    schema.config,
    'config:changed'
  ),
  'config:open': local('configOpen', empty),
  'terminal:spawn': command('terminalSpawn', obj({ kindId: text, workspaceId: text }), schema.agent, 'state:changed'),
  'terminal:attach': command('terminalAttach', obj({ id: text }), schema.agent.nullable()),
  'terminal:kill': command('terminalKill', obj({ agentId: text }), empty, 'state:changed'),
  'git:worktreeStatus': command(
    'worktreeStatus',
    obj({ workspaceId: text }),
    obj({ dirty: bool, hasOwnCommits: bool, missing: bool.optional() })
  ),
  'state:load': command('stateLoad', empty, schema.inventory),
  'project:add': command(
    'projectAdd',
    path.extend({ projectOnly: bool.optional() }),
    obj({ project: schema.project, workspace: schema.workspace }),
    'state:changed'
  ),
  'project:remove': command('projectRemove', obj({ projectId: text }), empty, 'state:changed'),
  'workspace:create': command(
    'workspaceCreate',
    obj({
      projectId: text,
      name: text,
      kindId: text,
      baseBranch: text.optional(),
      references: schema.reference.array().optional()
    }),
    schema.launched,
    'state:changed'
  ),
  'workspace:adopt': command(
    'workspaceAdopt',
    obj({ projectId: text, path: text, kindId: text }),
    schema.launched,
    'state:changed'
  ),
  'workspace:delete': command(
    'workspaceDelete',
    obj({ workspaceId: text, branchAction: z.enum(['keep', 'auto', 'delete']) }),
    obj({ branchKept: bool }),
    'state:changed'
  ),
  'recent:load': command('recentDirsLoad', empty, schema.recent),
  'git:orphanWorktrees': command('orphanWorktrees', cwd, obj({ path: text, branch: text }).array()),
  'git:deleteOrphan': command('deleteOrphanWorktree', path, empty, 'state:changed'),
  'diff:get': command(
    'diffGet',
    obj({ cwd: text, ref: text.optional(), full: bool.optional(), allChanges: bool.optional() }),
    schema.diff
  ),
  'diff:statusHash': command('diffStatusHash', cwd, text),
  'git:log': command(
    'gitLog',
    obj({ cwd: text, skip: num.optional() }),
    obj({ sha: text, short: text, author: text, date: text, subject: text }).array()
  ),
  'git:summary': command('gitSummary', cwd, schema.summary),
  'git:repoRoot': command('gitRepoRoot', cwd, text.nullable()),
  'git:branches': command('gitBranches', cwd, text.array()),
  'git:worktreeBranches': command('gitWorktreeBranches', cwd, obj({ ref: text, name: text }).array()),
  'git:checkout': command('gitCheckout', obj({ cwd: text, branch: text }), obj({ ok: bool, error: text.optional() })),
  'ports:list': command('localServers', empty, schema.server.array()),
  'ports:kill': command('localServerKill', obj({ pid: z.int().positive(), force: bool }), empty),
  'open:ide': local('openInIde', path),
  'open:ideFile': local('openFileInIde', obj({ url: text, location: text.optional() })),
  'open:external': local('openExternal', url),
  'shares:read': command(
    'readShare',
    obj({ id: z.uuid(), offset: z.int().min(0).max(MAX_FILE_BYTES) }),
    obj({ data: text.max((FILE_CHUNK_BYTES / 3) * 4), size: z.int().min(0).max(MAX_FILE_BYTES), version: z.uuid() })
  ),
  'files:urls': command('fileUrls', obj({ cwd: text, paths: text.array() }), text.nullable().array()),
  'dialog:pickDirectory': local('pickDirectory', empty),
  'clipboard:readText': local('clipboardReadText', empty),
  'web:info': local('webInfo', empty),
  'web:enroll': local('webEnroll', url),
  'web:leave': local('webLeave', empty)
}

const requests = {
  ...channels,
  'chat:pushInfo': command('chatPushInfo', empty, obj({ publicKey: text, enabled: bool })),
  'chat:pushSet': command(
    'chatPushSet',
    z.object({ endpoint: text.optional(), keys: z.record(text, text).optional() }).nullable(),
    empty
  )
}
export type Channel = keyof typeof channels
type Requests = typeof requests
type Payloads = { [K in keyof Requests]: ReturnType<Requests[K]['input']['parse']> }
type Results = { [K in keyof Requests]: Output<Requests[K]['method']> }
export type Handlers = {
  [K in Channel]: (arg: Payloads[K], client: string) => Results[K] | Promise<Results[K]>
}
export type Invoke = <K extends keyof Requests>(
  channel: K,
  ...args: Payloads[K] extends undefined ? [arg?: undefined] : [arg: Payloads[K]]
) => Promise<Results[K]>

// Keep the parser and handler indexed by the same channel, including when
// the channel name was received dynamically from Electron or WebRTC.
const parsers: { [K in keyof Requests]: { input: Parser<Payloads[K]>; output: Parser<Results[K]> } } = requests
export function parseInput<K extends keyof Requests>(key: K, value: unknown): Payloads[K] {
  return parsers[key].input.parse(value)
}
export function parseResult<K extends keyof Requests>(key: K, value: unknown): Results[K] {
  return parsers[key].output.parse(value)
}
export function hasKey<T extends object>(map: T, key: unknown): key is keyof T {
  return typeof key === 'string' && Object.hasOwn(map, key)
}

export const sends = {
  'pty:input': obj({ agentId: text, data: text }),
  'pty:resize': obj({ agentId: text, cols: z.int().positive(), rows: z.int().positive() }),
  'pty:sync': z.null(),
  'pty:view': obj({ agentId: text.nullable() })
}
export type Sends = { [K in keyof typeof sends]: z.infer<(typeof sends)[K]> }
export type Send = <K extends keyof Sends>(channel: K, arg: Sends[K]) => void
type Events = {
  'script:prompt': 'onScriptPrompt'
  'chat:changed': 'onChatChanged'
  'browser:state': 'onBrowserState'
  'browser:downloads': 'onBrowserDownloads'
  'browser:shortcut': 'onBrowserShortcut'
  'pty:data': 'onPtyData'
  'pty:exit': 'onPtyExit'
  'pty:title': 'onPtyTitle'
  'pty:state': 'onPtyState'
  'pty:reply': 'onPtyReply'
  'shares:changed': 'onSharesChanged'
  'state:changed': 'onStateChanged'
  'recent:changed': 'onRecentChanged'
  'config:changed': 'onConfigChanged'
}
type EventPayloads = { [K in keyof Events]: Parameters<Input<Events[K]>>[0] }
export type Subscribe = <K extends keyof Events>(channel: K, cb: (payload: EventPayloads[K]) => void) => () => void
export const remoteEvents: { [K in keyof Events]: z.ZodType<EventPayloads[K]> } = {
  'script:prompt': obj({ id: text, card: schema.approval.optional() }),
  'chat:changed': schema.update,
  'browser:state': z.never(),
  'browser:downloads': z.never(),
  'browser:shortcut': z.never(),
  'pty:data': obj({ agentId: text, data: z.union([text, z.instanceof(Uint8Array)]) }),
  'pty:exit': obj({ agentId: text, exitCode: num, resumable: bool.optional() }),
  'pty:title': obj({ agentId: text, title: text }),
  'pty:state': obj({ agentId: text, state: schema.status, activity: text.nullable() }),
  'shares:changed': obj({
    agentId: text,
    files: obj({
      id: z.uuid(),
      name: schema.sharedFileName,
      size: z.int().min(0).max(MAX_FILE_BYTES),
      expiresAt: z.int().positive()
    })
      .array()
      .max(MAX_SHARES)
  }),
  'pty:reply': obj({ agentId: text, text, at: num }),
  'state:changed': z.null().transform(() => undefined),
  'recent:changed': schema.recent,
  'config:changed': z.null().transform(() => undefined)
}
