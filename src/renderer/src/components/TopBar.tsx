import { useEffect, useState } from 'react'
import { selectedAgent, selectedProject, selectedWorkspace, useStore } from '../store'
import { basename } from '../util'
import { AgentIcon } from './AgentIcon'
import { StatusMark } from './StatusMark'
import { LocalServers } from './LocalServers'
import { ChatButton } from './Chat'
import { MachineBadge } from './Machines'
import { selectNextAttentionTerminal, setDiffFullFile, toggleOverlay } from '../actions'
import { activityLabel } from '../activity'
import logoWhite from '../assets/v-white.svg'
import type { GitSummary } from '../../../shared/types'
import { TOOLBAR_HEIGHT } from '../../../shared/layout'
import { shortcutLabel } from '../../../shared/platform-shortcuts'

export function TopBar(): React.JSX.Element {
  const agent = useStore(selectedAgent)
  const workspace = useStore(selectedWorkspace)
  const project = useStore(selectedProject)
  const config = useStore((s) => s.config)
  const title = useStore((s) => (agent ? s.titles[agent.id] ?? null : null))
  const overlay = useStore((s) => s.overlay)
  const isWeb = useStore((s) => s.isWeb)
  const nativeWindow = !isWeb || !!window.machines
  const machineActive = useStore((s) => s.machineActive)
  const active = useStore((s) => s.connection === 'online') && machineActive
  const compact = useStore((s) => s.compact)
  const attention = useStore((s) => s.workerTabs.some((w) => w.status === 'waiting' && w.workspaceId !== s.selectedWorkspaceId) || s.agents.some((a) => a.workspaceId !== s.selectedWorkspaceId && (s.unread[a.id] || s.statuses[a.id] === 'waiting')))
  const status = useStore((s) => (agent ? s.statuses[agent.id] ?? 'idle' : null))
  const activity = useStore((s) => (agent ? s.activities[agent.id] ?? null : null))
  const fullFile = useStore((s) => s.diffFullFile)
  const others = useStore((s) => s.agents.filter((a) => a.id !== s.selectedId && ((s.statuses[a.id] ?? 'idle') !== 'idle' || s.unread[a.id])).length)
  const agentCount = useStore((s) => s.agents.length)
  const [summary, setSummary] = useState<GitSummary | null>(null)
  const [branchesOpen, setBranchesOpen] = useState(false)
  const [branches, setBranches] = useState<string[]>([])
  const [branchError, setBranchError] = useState<string | null>(null)

  useEffect(() => {
    useStore.setState((s) => ({ browserMenus: { ...s.browserMenus, branches: branchesOpen } }))
    return () => { useStore.setState((s) => ({ browserMenus: { ...s.browserMenus, branches: false } })) }
  }, [branchesOpen])

  const cwd = active ? workspace?.path ?? null : null

  useEffect(() => {
    setBranchesOpen(false)
    setBranchError(null)
    if (!cwd) {
      setSummary(null)
      return
    }
    let cancelled = false
    const fetch = (): void => {
      window.vide
        .gitSummary(cwd)
        .then((s) => {
          if (!cancelled) setSummary(s)
        })
        .catch(() => {})
    }
    fetch()
    const timer = setInterval(fetch, 3000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [cwd])

  const openBranches = (): void => {
    if (!cwd || workspace?.kind !== 'main') return
    if (branchesOpen) {
      setBranchesOpen(false)
      return
    }
    setBranchError(null)
    window.vide
      .gitBranches(cwd)
      .then(setBranches)
      .catch(() => setBranches([]))
    setBranchesOpen(true)
  }

  const selectBranch = async (branch: string): Promise<void> => {
    if (!cwd || workspace?.kind !== 'main' || branch === summary?.branch) {
      setBranchesOpen(false)
      return
    }
    const res = await window.vide.gitCheckout(cwd, branch)
    if (res.ok) {
      setBranchesOpen(false)
      setBranchError(null)
      window.vide.gitSummary(cwd).then(setSummary).catch(() => {})
    } else {
      setBranchError(res.error ?? 'checkout failed')
    }
  }

  const kind = agent ? config?.agentKinds.find((k) => k.id === agent.kindId) ?? null : null

  return (
    <div
      className="fixed left-0 right-0 top-0 z-20 flex items-center border-b border-zinc-800 bg-zinc-900 select-none"
      style={{
        height: 'var(--toolbar-h)',
        paddingTop: compact ? 'env(safe-area-inset-top)' : 3,
        // Electron combines drag regions from the local page and the view above it.
        WebkitAppRegion: nativeWindow && machineActive ? 'drag' : undefined,
        ...(nativeWindow ? { left: 'env(titlebar-area-x, 0px)', right: 'auto', width: 'env(titlebar-area-width, 100%)' } : {})
      } as React.CSSProperties}
    >
      {compact && nativeWindow && /mac/i.test(navigator.platform) && <div className="w-[86px] shrink-0" />}
      {compact ? (
        <button
          onClick={() => useStore.setState((s) => ({ drawerOpen: !s.drawerOpen }))}
          aria-label="Workspaces"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          className="relative ml-1 mr-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-300 transition active:scale-95 active:bg-zinc-800"
        >
          <svg className="h-5 w-5" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M3.5 6h13M3.5 10h13M3.5 14h8" /></svg>
          {attention && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-zinc-900" />}
        </button>
      ) : (
        <div style={{ width: nativeWindow && /mac/i.test(navigator.platform) ? 88 : 14, flexShrink: 0 }} />
      )}
      <MachineBadge />
      {!nativeWindow && active && <span className="mr-2 text-[10px] font-medium text-emerald-400" title="Connected directly over WebRTC">P2P</span>}

      <div className="flex min-w-0 flex-1 items-center gap-3 h-full">
        {workspace ? (
          <>
            {agent && kind && <span style={{ color: kind.color }} className="shrink-0 flex items-center"><AgentIcon kindId={kind.id} size={15} /></span>}
            <span className="truncate text-sm font-medium text-zinc-100 leading-none">
              {compact ? (
                <>
                  <span className="text-zinc-500">{project?.name} / </span>
                  {workspace.kind === 'main' ? 'Main' : workspace.name}
                </>
              ) : (
                <>{project?.name} / {workspace.kind === 'main' ? 'Main' : workspace.name}</>
              )}
            </span>
            {status === 'busy' && (
              <span className="flex shrink-0 items-center gap-1.5 text-xs leading-none text-emerald-400">
                <StatusMark status="busy" size={9} />
                {activityLabel(activity)}
              </span>
            )}
            {status === 'waiting' && (
              <span className="flex shrink-0 items-center gap-1.5 text-xs leading-none text-amber-400">
                <StatusMark status="waiting" size={9} />
                Needs input
              </span>
            )}
            {agent && !compact && <><span className="shrink-0 text-xs text-zinc-500 leading-none">·</span><span className="shrink-0 truncate text-xs text-zinc-400 leading-none">{title ?? agent.sessionName}</span></>}

            {summary?.branch && !compact && (
              <div
                className="relative shrink-0"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              >
                <button
                  onClick={openBranches}
                  className={`flex items-center gap-1 rounded px-1 py-0.5 text-xs text-zinc-400 leading-none transition ${workspace.kind === 'main' ? 'hover:bg-zinc-800 hover:text-zinc-200' : ''}`}
                  title={workspace.kind === 'main' ? 'Switch branch' : 'Workspace branch'}
                >
                  <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="currentColor">
                    <path d="M11.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5zm-2.25.75a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 9.5 3.25zM4.25 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5zM2 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 2 3.25z" />
                  </svg>
                  {summary.branch}
                  {workspace.kind === 'main' && <span className="text-zinc-600">▾</span>}
                </button>
                {branchesOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setBranchesOpen(false)} />
                    <div className="absolute left-0 top-full z-40 mt-1 max-h-72 min-w-44 overflow-y-auto rounded-md border border-zinc-700 bg-zinc-900 py-1 shadow-lg">
                      {branches.length === 0 && (
                        <div className="px-2 py-1 text-xs text-zinc-600">no branches</div>
                      )}
                      {branches.map((b) => (
                        <button
                          key={b}
                          onClick={() => void selectBranch(b)}
                          className={`flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs transition hover:bg-zinc-800 ${
                            b === summary.branch ? 'text-emerald-400' : 'text-zinc-300'
                          }`}
                        >
                          <span className="w-3 shrink-0 text-center">
                            {b === summary.branch ? '✓' : ''}
                          </span>
                          <span className="truncate">{b}</span>
                        </button>
                      ))}
                      {branchError && (
                        <div className="border-t border-zinc-800 px-2 py-1 text-[11px] text-red-400">
                          {branchError}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {!compact && summary && (summary.ahead > 0) && (
              <span className="shrink-0 rounded bg-emerald-950/50 px-1.5 py-0.5 text-[11px] leading-none text-emerald-400">
                ↑{summary.ahead}
              </span>
            )}
            {!compact && summary && (summary.behind > 0) && (
              <span className="shrink-0 rounded bg-amber-950/50 px-1.5 py-0.5 text-[11px] leading-none text-amber-400">
                ↓{summary.behind}
              </span>
            )}

            {!compact && summary && (summary.modified > 0 || summary.staged > 0 || summary.untracked > 0) && (
              <span className="flex shrink-0 items-center gap-1.5 leading-none">
                {summary.staged > 0 && (
                  <span className="text-[11px] leading-none text-emerald-400">+{summary.staged}</span>
                )}
                {summary.modified > 0 && (
                  <span className="text-[11px] leading-none text-amber-400">~{summary.modified}</span>
                )}
                {summary.untracked > 0 && (
                  <span className="text-[11px] leading-none text-blue-400">?{summary.untracked}</span>
                )}
              </span>
            )}

            {workspace.kind === 'worktree' && !compact && (
              <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] leading-none text-zinc-400">
                {basename(workspace.path)}
              </span>
            )}
          </>
        ) : (
          <span className="flex items-center gap-2">
            <img src={logoWhite} alt="vide" className="h-4 w-4 shrink-0" />
            <span className="text-sm font-medium text-zinc-500">vide</span>
          </span>
        )}
      </div>

      <div className={`flex shrink-0 items-center h-full ${compact ? 'gap-0.5 pr-1.5' : 'gap-1 pr-3'}`} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <ChatButton />
        {isWeb && overlay === 'diff' && (
          <div role="group" aria-label="Diff view" className="mr-1 flex shrink-0 rounded-lg bg-zinc-950 p-0.5 ring-1 ring-zinc-800">
            {([['Changes', false], ['Full file', true]] as const).map(([label, full]) => (
              <button
                key={label}
                aria-pressed={fullFile === full}
                onClick={() => setDiffFullFile(full)}
                className={`rounded-md font-medium transition ${compact ? 'px-2 py-1.5 text-xs' : 'px-2 py-0.5 text-[11px]'} ${fullFile === full ? 'bg-zinc-700 text-zinc-100 shadow-sm' : 'text-zinc-500 hover:text-zinc-300'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {isWeb && agentCount > 1 && (
          <button
            onClick={selectNextAttentionTerminal}
            aria-label={`Next agent (${others} active)`}
            title="Next agent, most recently updated first"
            className={`relative flex items-center justify-center text-zinc-300 transition hover:bg-zinc-800 active:scale-95 ${compact ? 'h-10 w-10 rounded-xl' : 'h-6 w-7 rounded-md'}`}
          >
            <svg className={compact ? 'h-4 w-4' : 'h-3.5 w-3.5'} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2 8h9M8 4.5 11.5 8 8 11.5M14 3v10" /></svg>
            {others > 0 && <span className={`absolute flex min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-semibold leading-4 text-zinc-950 ${compact ? 'right-1 top-1' : '-right-1 -top-1'}`}>{others}</span>}
          </button>
        )}
        {workspace && (
          <>
            <button
              onClick={() => toggleOverlay('diff')}
              className={`flex items-center justify-center text-xs transition ${compact ? 'h-10 w-10 rounded-xl active:scale-95' : 'h-6 w-7 rounded-md'} ${
                overlay === 'diff' ? 'bg-zinc-700 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
              }`}
              title={`Diff (${shortcutLabel('D')})`}
            >
              <svg className={compact ? 'h-4 w-4' : 'h-3.5 w-3.5'} viewBox="0 0 16 16" fill="currentColor">
                <path d="M1 1h6v6H1zm8 0h6v6H9zM1 9h6v6H1zm8 0h6v6H9z" opacity="0.3" />
                <path d="M4 3v2M4 2v2M3 4h2M11 11v2M11 10v2M10 12h2" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
              </svg>
            </button>
            {!isWeb && <button
              onClick={() => void window.vide.openInIde(workspace.path).catch((error) => alert(`Could not open VS Code: ${error instanceof Error ? error.message : String(error)}`))}
              className="flex items-center gap-1.5 rounded-md h-6 px-2 text-xs text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
              title="Open in IDE"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="currentColor">
                <path d="M14.85 3.1 11.5 2.2 8.4 4.3 5.3 2.2 2 3.1v9.8l3.3.9 3.1-2.1 3.1 2.1 3.3-.9V3.1zM5.3 11.3l-2.3.6V4.1l2.3-.6v7.8zm.5-7.3 2.6 1.8v6.4L5.8 10.4V4zm4.4 6.4V5.8l2.6-1.8v6.4l-2.6 1.8zm3.1-6.7-2.3.6v7.8l2.3-.6V3.7z" />
              </svg>
              IDE
            </button>}
          </>
        )}
        {!isWeb && workspace && <button title={`Browser (${shortcutLabel('B')})`} aria-label="Toggle browser" className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800" onClick={() => useStore.setState((s) => ({ browserOpen: !s.browserOpen }))}>Browser</button>}
        <LocalServers />
      </div>
    </div>
  )
}

export { TOOLBAR_HEIGHT }
