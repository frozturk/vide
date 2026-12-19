import { app } from 'electron'
import { randomUUID } from 'crypto'
import { homedir } from 'os'
import { join } from 'path'
import type { Inventory, SessionAgent, TerminalSnapshot } from '../shared/types'
import { overview } from '../shared/machines'
import { getBrowser } from './browser'
import { ChatService } from './chat'
import { codexProvider, readCodexHistory, readConversation } from './chatCodex'
import { acceptsPrompt } from './agentCommands'
import { broadcast, DESKTOP, post } from './clients'
import { getConfig } from './config'
import { defaultShell } from './platform'
import {
  describeWorker,
  sendWorkerMessage,
  resumeCodexPty,
  takeIdleCodex,
  finishCodexTransfer,
  killPty,
  terminalReadTarget,
  readClaudeTerminal
} from './pty'
import { isDevelopmentRuntime } from './runtime'
import { loadState, updateState, saveWorkspaceReferences } from './state'
import { requireAgentCheckout, withWorkspace } from './services/workspaceAccess'
import { createWorkspace } from './services/workspaces'
import { notifyChat } from './web'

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

export function currentInventory(): Inventory {
  const { version, projects, workspaces, agents } = loadState()
  const workerTabs = service?.workerTabs() ?? []
  return { version, projects, workspaces, agents, workerTabs }
}

export async function machineOverview() {
  return overview(currentInventory(), service?.pending(), describeWorker, getBrowser().workspaceIds())
}

export function chat(): ChatService {
  service ??= new ChatService(
    join(app.getPath('userData'), isDevelopmentRuntime() ? 'chats.dev' : 'chats'),
    join(homedir(), '.vide', isDevelopmentRuntime() ? 'orchestrator-dev' : 'orchestrator'),
    {
      state: async () => loadState(),
      saveReferences: (workspace, references) => {
        saveWorkspaceReferences(workspace, references)
        broadcast('state:changed', null)
      },
      kinds: () => getConfig().agentKinds,
      readTarget: terminalReadTarget,
      history: (agent, id, cursor, signal) =>
        agent.kindId === 'claude'
          ? readClaudeTerminal(agent, id, cursor, signal)
          : readCodexHistory(agent.cwd, id, cursor, signal),
      terminal: readTerminal,
      describe: describeWorker,
      send: sendWorkerMessage,
      transfer: (agent, scope, commit, threadId) =>
        withWorkspace(agent.cwd, async () => {
          await requireAgentCheckout(loadState(), agent)
          const cfg = getConfig()
          if (!cfg.agentKinds.some((k) => k.id === 'codex' && acceptsPrompt(k)))
            throw new Error('Switching requires the built-in Codex command')
          let result
          if (threadId) {
            await readConversation(agent.cwd, threadId)
            await resumeCodexPty(agent, threadId, cfg.shell || defaultShell())
            result = { threadId }
          } else result = await takeIdleCodex(agent, readConversation)
          try {
            commit(result, (handoffId) =>
              updateState((state) => {
                const workspace = state.workspaces.find((w) => w.id === agent.workspaceId)
                if (!workspace) throw new Error('Workspace no longer available')
                const agents = state.agents.filter((a) => a.id !== agent.id)
                if (threadId)
                  agents.push({ ...agent, workspaceId: workspace.id, createdAt: agent.createdAt ?? Date.now() })
                return { ...state, agents, lastHandoffs: { ...state.lastHandoffs, [scope]: handoffId } }
              })
            )
          } catch (error) {
            if (threadId) await killPty(agent)
            else finishCodexTransfer(agent.id, false)
            throw error
          }
          if (!threadId) finishCodexTransfer(agent.id, true)
          broadcast('state:changed', null)
        }),
      start: (req, prompt, chat) =>
        createWorkspace(req, DESKTOP, { mode: 'terminal', prompt }, chat).then(publishWorkspace),
      prepare: (req, chat) => createWorkspace(req, DESKTOP, { mode: 'prepare' }, chat).then(publishWorkspace)
    },
    (event) => {
      broadcast('chat:changed', event)
      notifyChat(event)
    },
    codexProvider
  )
  return service
}

function publishWorkspace<T>(result: T): T {
  broadcast('state:changed', null)
  return result
}

let chatTimer: NodeJS.Timeout | undefined
export function mayHaveWorker(id: string, projectId: string) {
  return service?.mayHaveWorker(id, projectId) ?? false
}
export function workspaceBusy(id: string) {
  return service?.busy(id) ?? false
}
export function removeProjectChat(scope: string) {
  service?.removeProject(scope)
}

export function startChats(): void {
  const instance = chat()
  chatTimer = setInterval(() => {
    void instance.tick().catch(console.error)
  }, 2000)
}

export function stopChats(): void {
  clearInterval(chatTimer)
  service?.close()
}

export function resolveTerminalRead(id: string, snapshot: TerminalSnapshot | null) {
  terminalReads.get(id)?.(snapshot)
}
