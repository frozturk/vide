import { runtime } from '../runtime'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { WorkerPane } from './WorkerPane'
import {
  openChat,
  selectWorker,
  syncState,
  openAddTerminalDialog,
  openSpawnDialog,
  requestClose,
  selectAgent,
  spawnInDir
} from '../actions'
import { selectedWorkerTab, useStore } from '../store'
import { attachTerminal } from '../terminals'
import { workspaceTerminals } from '../workspaceNavigation'
import { AgentIcon } from './AgentIcon'
import { SearchBar } from './SearchBar'
import { Chat } from './Chat'
import { basename } from '../util'
import { shortcutLabel } from '../../../shared/platform-shortcuts'

export function TerminalPane(): React.JSX.Element {
  const agents = useStore((s) => s.agents)
  const titles = useStore((s) => s.titles)
  const selectedId = useStore((s) => s.selectedId)
  const selectedWorkspaceId = useStore((s) => s.selectedWorkspaceId)
  const config = useStore((s) => s.config)
  const compact = useStore((s) => s.compact)
  const chatOwner = useStore((s) => s.workspaces.find((w) => w.id === s.selectedWorkspaceId)?.chatOwner)
  const showStartup = useStore((s) => !s.booting && !s.chatScope && !s.agents.length) && !chatOwner
  const workspaceAgents = workspaceTerminals(agents, selectedWorkspaceId)
  const workers = useStore((s) => s.workerTabs).filter((w) => w.workspaceId === selectedWorkspaceId)
  const inChat = useStore((s) => !!s.chatScope)
  const current = useStore(selectedWorkerTab)
  const workerTabs = workers.map((worker) => (
    <button
      key={worker.agentId}
      title={worker.title}
      onClick={() => selectWorker(worker.agentId)}
      className={`flex h-6 max-w-48 shrink-0 items-center gap-1.5 rounded px-2 text-xs ${current === worker ? 'bg-zinc-700 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-800'}`}
    >
      <AgentIcon kindId={worker.kindId} size={13} />
      <span className="truncate">{worker.title}</span>
    </button>
  ))
  const empty = current ? (
    !inChat && <WorkerPane key={current.agentId} worker={current} />
  ) : showStartup ? (
    <Chat scope="all" startup>
      <EmptyState />
    </Chat>
  ) : selectedWorkspaceId && workspaceAgents.length === 0 ? (
    <WorkspaceEmpty owner={chatOwner} />
  ) : null
  const projectId = useStore((s) => s.workspaces.find((w) => w.id === s.selectedWorkspaceId)?.projectId)
  const idle = useStore((s) => selectedId && s.statuses[selectedId] === 'idle')
  const [switching, setSwitching] = useState(false)
  const switchChat = projectId &&
    selectedId &&
    workspaceAgents.some((agent) => agent.id === selectedId && agent.kindId === 'codex') && (
      <button
        className="shrink-0 rounded-lg border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
        disabled={!idle || switching}
        title="Continue an idle Codex session in Vide Chat"
        onClick={async () => {
          if (
            !confirm(
              'Close this idle Codex tab and continue the same conversation in Vide Chat? Any unsent terminal input will be lost.'
            )
          )
            return
          setSwitching(true)
          try {
            const scope = await window.vide.chatSwitch(projectId, selectedId, 'chat')
            await syncState()
            if (useStore.getState().workerTabs.some((w) => w.agentId === selectedId)) selectWorker(selectedId)
            else openChat(scope)
          } catch (e) {
            alert(String(e))
          } finally {
            setSwitching(false)
          }
        }}
      >
        Chat
      </button>
    )
  const selectedTab = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    selectedTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [selectedId])
  if (compact)
    return (
      <div className="relative h-full w-full">
        {selectedWorkspaceId && (
          <div className="absolute inset-x-0 top-0 flex h-9 items-center border-b border-zinc-800/80 bg-zinc-900">
            <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2">
              {workerTabs}
              {workspaceAgents.map((agent) => {
                const kind = config?.agentKinds.find((k) => k.id === agent.kindId)
                const title = titles[agent.id] || agent.title
                const active = agent.id === selectedId
                return (
                  <button
                    key={agent.id}
                    ref={active ? selectedTab : undefined}
                    onClick={() => selectAgent(agent.id, 'click')}
                    className={`flex h-7 max-w-44 shrink-0 items-center gap-1.5 rounded-lg pl-2.5 text-[13px] transition active:scale-95 ${active ? 'bg-zinc-700/80 pr-1 text-zinc-50' : 'pr-2.5 text-zinc-500'}`}
                  >
                    <span style={{ color: kind?.color }}>
                      <AgentIcon kindId={agent.kindId} size={13} />
                    </span>
                    <span className="truncate">{title}</span>
                    {active && (
                      <span
                        role="button"
                        aria-label="Close terminal"
                        onClick={(e) => {
                          e.stopPropagation()
                          void requestClose()
                        }}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-zinc-400 active:bg-zinc-600"
                      >
                        ×
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            {switchChat}
            <button
              onClick={openAddTerminalDialog}
              aria-label="Add terminal"
              className="mr-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-lg text-zinc-400 transition active:scale-95 active:bg-zinc-800"
            >
              +
            </button>
          </div>
        )}
        <div
          className={`overflow-hidden ${selectedWorkspaceId ? 'absolute inset-x-0 bottom-0 top-9' : 'absolute inset-0'}`}
        >
          {agents.map((a) => (
            <TerminalHost key={a.id} id={a.id} visible={a.id === selectedId && a.workspaceId === selectedWorkspaceId} />
          ))}
          <SearchBar />
          {empty}
        </div>
      </div>
    )
  return (
    <div className="relative h-full w-full">
      {selectedWorkspaceId && (
        <div className="no-scrollbar absolute inset-x-0 top-0 flex h-8 items-center gap-1 overflow-x-auto border-b border-zinc-800 bg-zinc-900 px-2">
          {workerTabs}
          {workspaceAgents.map((agent) => {
            const kind = config?.agentKinds.find((k) => k.id === agent.kindId)
            const title = titles[agent.id] || agent.title
            return (
              <button
                key={agent.id}
                title={title}
                onClick={() => selectAgent(agent.id, 'click')}
                className={`group relative flex h-6 max-w-48 items-center gap-1.5 rounded px-2 text-xs ${agent.id === selectedId ? 'bg-zinc-700 text-zinc-100' : 'text-zinc-500 hover:bg-zinc-800'}`}
              >
                <span style={{ color: kind?.color }}>
                  <AgentIcon kindId={agent.kindId} size={12} />
                </span>
                <span className="truncate">{title}</span>
                <span
                  role="button"
                  aria-label="Close terminal"
                  title="Close terminal"
                  onClick={(e) => {
                    e.stopPropagation()
                    selectAgent(agent.id, 'click')
                    void requestClose()
                  }}
                  className={`invisible absolute right-1 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-zinc-400 hover:bg-zinc-600 hover:text-zinc-100 group-hover:visible ${agent.id === selectedId ? 'bg-zinc-700' : 'bg-zinc-800'}`}
                >
                  ×
                </span>
              </button>
            )
          })}
          <button
            onClick={openAddTerminalDialog}
            title={`Add terminal (${shortcutLabel('T')})`}
            className="flex h-6 w-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            +
          </button>
          {switchChat}
        </div>
      )}
      <div className={selectedWorkspaceId ? 'absolute inset-x-0 bottom-0 top-8' : 'absolute inset-0'}>
        {agents.map((a) => (
          <TerminalHost key={a.id} id={a.id} visible={a.id === selectedId && a.workspaceId === selectedWorkspaceId} />
        ))}
        <SearchBar />
        {empty}
      </div>
    </div>
  )
}

function TerminalHost({ id, visible }: { id: string; visible: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const mount = useStore(
    (s) => runtime.local || (visible && !s.booting && s.machineActive && s.connection === 'online' && !s.chatScope)
  )
  useLayoutEffect(() => {
    if (ref.current && mount) attachTerminal(id, ref.current)
  }, [id, mount])
  return <div ref={ref} className="absolute inset-0" style={{ display: visible ? 'block' : 'none' }} />
}

export function EmptyState(): React.JSX.Element {
  const config = useStore((s) => s.config)
  const recentDirs = useStore((s) => s.recentDirs)
  const compact = useStore((s) => s.compact)
  const kinds = config?.agentKinds.filter((k) => k.command) ?? []
  const launch = (kindId: string): void => {
    if (!runtime.canPickDirectory) return openSpawnDialog()
    void window.vide.pickDirectory().then((dir) => {
      if (dir) void spawnInDir(dir, kindId)
    })
  }
  return (
    <div className="flex h-full items-center justify-center overflow-clip [container-type:size]">
      <div
        className={`flex max-h-full w-full max-w-2xl flex-col gap-[clamp(0.5rem,5cqh,2rem)] py-[clamp(0.5rem,6cqh,3rem)] ${compact ? 'px-5' : 'px-8'}`}
      >
        <div className="shrink-0 text-center">
          <div className="mb-3 text-2xl font-bold text-zinc-200">No agents running</div>
          <div className="flex items-center justify-center gap-3 text-sm text-zinc-500">
            {compact ? (
              'Pick an agent to start'
            ) : (
              <>
                Press{' '}
                <kbd className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-300">
                  {shortcutLabel('T')}
                </kbd>{' '}
                to start an agent
              </>
            )}
            <span className="text-zinc-700">·</span>
            <button
              onClick={() => useStore.setState({ settingsOpen: true })}
              className="text-zinc-400 hover:text-zinc-200"
            >
              Settings
            </button>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap justify-center gap-2">
          {kinds.map((kind) => (
            <button
              key={kind.id}
              onClick={() => launch(kind.id)}
              className="flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-800/50 px-4 py-2 text-sm font-medium text-zinc-300 transition hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <span style={{ color: kind.color }}>
                <AgentIcon kindId={kind.id} size={16} />
              </span>
              {kind.name}
            </button>
          ))}
        </div>
        {recentDirs.length > 0 && (
          <div className="flex min-h-0 flex-col">
            <div className="mb-2 shrink-0 px-1 text-xs font-semibold uppercase tracking-wider text-zinc-600">
              Recent
            </div>
            <div
              role="region"
              aria-label="Recent folders"
              className="min-h-0 space-y-1 overflow-x-hidden overflow-y-auto overscroll-contain"
            >
              {recentDirs.map((d) => (
                <RecentDirRow key={d.path} path={d.path} kinds={kinds} compact={compact} />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function RecentDirRow({
  path,
  kinds,
  compact
}: {
  path: string
  kinds: { id: string; name: string; color: string }[]
  compact: boolean
}): React.JSX.Element {
  const [hovered, setHovered] = useState(false)
  return (
    <div
      className="group flex items-center gap-2 rounded-md px-3 py-2 text-sm text-zinc-400 transition hover:bg-zinc-800/50 hover:text-zinc-200"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <svg className="h-4 w-4 shrink-0 text-zinc-600" viewBox="0 0 16 16" fill="currentColor">
        <path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-7.5A1.75 1.75 0 0 0 14.25 4H7.5L5.696 2.293A1.75 1.75 0 0 0 4.477 1.75L4.25 1H1.75z" />
      </svg>
      <button onClick={() => void spawnInDir(path)} className="min-w-0 flex-1 truncate text-left">
        {basename(path)}
      </button>
      <div
        className={`flex shrink-0 items-center gap-1 transition ${hovered || compact ? 'opacity-100' : 'opacity-0'}`}
      >
        {kinds.map((kind) => (
          <button
            key={kind.id}
            onClick={() => void spawnInDir(path, kind.id)}
            className={`flex items-center justify-center rounded-md hover:bg-zinc-700 ${compact ? 'h-9 w-9' : 'h-6 w-6'}`}
            style={{ color: kind.color }}
            title={kind.name}
          >
            <AgentIcon kindId={kind.id} size={14} />
          </button>
        ))}
      </div>
      {!compact && <span className="shrink-0 text-xs text-zinc-700">{path}</span>}
    </div>
  )
}

function WorkspaceEmpty({ owner }: { owner?: string }): React.JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <div className="text-sm text-zinc-500">This workspace has no running terminals.</div>
      {owner && (
        <button className="rounded-lg bg-zinc-100 px-4 py-2 text-sm text-zinc-900" onClick={() => openChat(owner)}>
          Open Vide Chat
        </button>
      )}
      <button
        onClick={openAddTerminalDialog}
        className="rounded-lg border border-zinc-700 px-4 py-2 text-sm text-zinc-300 hover:bg-zinc-800"
      >
        Launch Agent or Shell
      </button>
    </div>
  )
}
