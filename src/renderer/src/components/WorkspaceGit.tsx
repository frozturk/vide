import { useEffect, useState } from 'react'
import type { GitSummary, Workspace } from '../../../shared/types'
import { useStore, useToolbarMenu } from '../store'

export function WorkspaceGit({ workspace }: { workspace: Workspace }) {
  const [summary, setSummary] = useState<GitSummary | null>(null)
  const [branchesOpen, setBranchesOpen] = useToolbarMenu('branches')
  const [branches, setBranches] = useState<string[]>([])
  const [branchError, setBranchError] = useState<string | null>(null)

  const cwd = workspace.path
  const [revision, setRevision] = useState(0)
  const visible = useStore((s) => s.windowVisible)

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const value = await window.vide.gitSummary(cwd).catch(() => null)
      if (cancelled) return
      setSummary(value)
      if (!value?.branch) setBranchesOpen(false)
      timer = setTimeout(refresh, document.hasFocus() ? 3000 : 10000)
    }
    const wake = () => setRevision((value) => value + 1)
    window.addEventListener('focus', wake)
    void refresh()
    return () => {
      cancelled = true
      clearTimeout(timer)
      window.removeEventListener('focus', wake)
    }
  }, [cwd, revision, visible, setBranchesOpen])

  useEffect(() => {
    if (!branchesOpen) return
    let cancelled = false
    void window.vide
      .gitBranches(cwd)
      .then((branches) => {
        if (!cancelled) setBranches(branches)
      })
      .catch((error) => {
        if (!cancelled) setBranchError(String(error))
      })
    return () => {
      cancelled = true
    }
  }, [cwd, branchesOpen])

  function openBranches() {
    if (workspace.kind !== 'main') return
    setBranchError(null)
    setBranches([])
    setBranchesOpen(!branchesOpen)
  }

  const selectBranch = async (branch: string): Promise<void> => {
    if (workspace.kind !== 'main' || branch === summary?.branch) {
      setBranchesOpen(false)
      return
    }
    const res = await window.vide.gitCheckout(cwd, branch).catch((error) => ({ ok: false, error: String(error) }))
    if (res.ok) {
      setBranchesOpen(false)
      setBranchError(null)
      setRevision((value) => value + 1)
    } else {
      setBranchError(res.error ?? 'checkout failed')
    }
  }

  return (
    <>
      {summary?.branch && (
        <div className="relative shrink-0" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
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
                {branches.length === 0 && <div className="px-2 py-1 text-xs text-zinc-600">no branches</div>}
                {branches.map((b) => (
                  <button
                    key={b}
                    onClick={() => void selectBranch(b)}
                    className={`flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs transition hover:bg-zinc-800 ${
                      b === summary.branch ? 'text-emerald-400' : 'text-zinc-300'
                    }`}
                  >
                    <span className="w-3 shrink-0 text-center">{b === summary.branch ? '✓' : ''}</span>
                    <span className="truncate">{b}</span>
                  </button>
                ))}
                {branchError && (
                  <div className="border-t border-zinc-800 px-2 py-1 text-[11px] text-red-400">{branchError}</div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {summary && summary.ahead > 0 && (
        <span className="shrink-0 rounded bg-emerald-950/50 px-1.5 py-0.5 text-[11px] leading-none text-emerald-400">
          ↑{summary.ahead}
        </span>
      )}
      {summary && summary.behind > 0 && (
        <span className="shrink-0 rounded bg-amber-950/50 px-1.5 py-0.5 text-[11px] leading-none text-amber-400">
          ↓{summary.behind}
        </span>
      )}

      {summary && (summary.modified > 0 || summary.staged > 0 || summary.untracked > 0) && (
        <span className="flex shrink-0 items-center gap-1.5 leading-none">
          {summary.staged > 0 && <span className="text-[11px] leading-none text-emerald-400">+{summary.staged}</span>}
          {summary.modified > 0 && <span className="text-[11px] leading-none text-amber-400">~{summary.modified}</span>}
          {summary.untracked > 0 && (
            <span className="text-[11px] leading-none text-blue-400">?{summary.untracked}</span>
          )}
        </span>
      )}
    </>
  )
}
