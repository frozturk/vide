import { useState } from 'react'
import { runtime } from '../runtime'
import { basename, dirname } from '../util'
import { FileIcon } from './FileIcon'
import type { DiffFile, DiffResult, GitCommit } from '../../../shared/types'

export const STATUS_LETTER: Record<DiffFile['status'], { letter: string; color: string }> = {
  modified: { letter: 'M', color: '#f59e0b' },
  added: { letter: 'A', color: '#4ade80' },
  deleted: { letter: 'D', color: '#ef4444' },
  renamed: { letter: 'R', color: '#60a5fa' },
  untracked: { letter: 'U', color: '#4ade80' }
}

export function DiffFileList({
  result,
  compact,
  selectedPath,
  setSelectedPath,
  openFile
}: {
  result: Extract<DiffResult, { kind: 'ok' }>
  compact: boolean
  selectedPath: string | null
  setSelectedPath: (path: string) => void
  openFile: (path: string) => void
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {result.files.map((f) => {
        const s = STATUS_LETTER[f.status]
        return (
          <div
            key={f.path}
            onClick={() => setSelectedPath(f.path)}
            className={`group flex w-full cursor-pointer items-center gap-1 px-1.5 text-left text-xs hover:bg-zinc-900 ${compact ? 'py-2.5' : 'py-1.5'} ${
              f.path === selectedPath ? 'bg-zinc-900' : ''
            }`}
            title={f.path}
          >
            <FileIcon path={f.path} />
            <span className="min-w-0 flex-1 truncate">
              <span className="text-zinc-300">{basename(f.path)}</span>
              {dirname(f.path) && <span className="ml-1.5 text-zinc-600">{dirname(f.path)}</span>}
            </span>
            {runtime.canOpenIde && f.status !== 'deleted' && (
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  openFile(f.path)
                }}
                className="hidden shrink-0 rounded px-0.5 text-zinc-500 hover:text-zinc-200 group-hover:block"
                title="Open in IDE (o)"
              >
                <svg className="h-3 w-3" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M3.75 2A1.75 1.75 0 0 0 2 3.75v8.5C2 13.216 2.784 14 3.75 14h8.5A1.75 1.75 0 0 0 14 12.25v-3.5a.75.75 0 0 0-1.5 0v3.5a.25.25 0 0 1-.25.25h-8.5a.25.25 0 0 1-.25-.25v-8.5a.25.25 0 0 1 .25-.25h3.5a.75.75 0 0 0 0-1.5h-3.5z" />
                  <path d="M9.5 2a.75.75 0 0 0 0 1.5h1.94L7.22 7.72a.75.75 0 1 0 1.06 1.06l4.22-4.22v1.94a.75.75 0 0 0 1.5 0V2.75A.75.75 0 0 0 13.25 2H9.5z" />
                </svg>
              </button>
            )}
            <span className="w-3 shrink-0 text-center font-mono font-bold" style={{ color: s.color }}>
              {s.letter}
            </span>
          </div>
        )
      })}
      {result.truncated > 0 && (
        <div className="px-2 py-1.5 text-xs text-zinc-600">
          {result.truncated} {result.truncated === 1 ? 'file' : 'files'} omitted
        </div>
      )}
    </div>
  )
}

export function GitTree({
  commits,
  selectedRef,
  allChanges,
  hasMore,
  onSelect,
  onSelectAll,
  onLoadMore
}: {
  commits: GitCommit[]
  selectedRef: string | null
  allChanges: boolean
  hasMore: boolean
  onSelect: (ref: string | null) => void
  onSelectAll: () => void
  onLoadMore: () => void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(() => localStorage.getItem('diffTreeExpanded') === '1')
  function onToggle() {
    localStorage.setItem('diffTreeExpanded', expanded ? '0' : '1')
    setExpanded(!expanded)
  }
  return (
    <div className="shrink-0 border-t border-zinc-800">
      <button
        onClick={onToggle}
        className="flex w-full items-center gap-1 px-1.5 py-1.5 text-left text-xs font-semibold text-zinc-400 outline-none focus:outline-none hover:bg-zinc-900"
      >
        <span className="inline-block w-3 shrink-0 text-center text-zinc-600">{expanded ? '▾' : '▸'}</span>
        <span className="flex-1">Commits</span>
      </button>
      {expanded && (
        <div className="max-h-64 overflow-y-auto border-t border-zinc-900">
          <button
            onClick={() => onSelect(null)}
            className={`flex w-full items-center gap-1 px-1.5 py-1.5 text-left text-xs outline-none focus:outline-none hover:bg-zinc-900 ${
              selectedRef === null && !allChanges ? 'bg-zinc-900' : ''
            }`}
          >
            <span className="w-14 shrink-0 font-mono text-emerald-400">working</span>
            <span className="min-w-0 flex-1 truncate text-zinc-300">Uncommitted vs HEAD</span>
          </button>
          <button
            onClick={onSelectAll}
            className={`flex w-full items-center gap-1 px-1.5 py-1.5 text-left text-xs outline-none focus:outline-none hover:bg-zinc-900 ${
              selectedRef === null && allChanges ? 'bg-zinc-900' : ''
            }`}
          >
            <span className="w-14 shrink-0 font-mono text-sky-400">all</span>
            <span className="min-w-0 flex-1 truncate text-zinc-300">All changes vs base</span>
          </button>
          {commits.map((c) => (
            <button
              key={c.sha}
              onClick={() => onSelect(c.sha)}
              className={`flex w-full items-center gap-1 px-1.5 py-1.5 text-left text-xs outline-none focus:outline-none hover:bg-zinc-900 ${
                selectedRef === c.sha ? 'bg-zinc-900' : ''
              }`}
              title={`${c.short} · ${c.author} · ${c.date}`}
            >
              <span className="w-14 shrink-0 font-mono text-amber-500">{c.short}</span>
              <span className="min-w-0 flex-1 truncate text-zinc-300">{c.subject}</span>
              <span className="shrink-0 text-zinc-600">{c.date}</span>
            </button>
          ))}
          {hasMore && (
            <button
              onClick={onLoadMore}
              className="w-full px-1.5 py-1.5 text-left text-xs text-zinc-500 outline-none focus:outline-none hover:bg-zinc-900 hover:text-zinc-300"
            >
              <span className="inline-block w-14" />
              load more…
            </button>
          )}
        </div>
      )}
    </div>
  )
}
