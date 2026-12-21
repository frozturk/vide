import { useEffect, useState } from 'react'
import type { BrowserDownload, DownloadAction } from '../../../shared/types'

function size(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
}

export function useBrowserDownloads(workspaceId: string | null) {
  const [items, setItems] = useState<BrowserDownload[]>([])
  const [error, setError] = useState<string>()
  useEffect(() => {
    setItems([])
    setError(undefined)
    if (!workspaceId) return
    let initial = true
    const off = window.vide.onBrowserDownloads((update) => {
      if (update.workspaceId !== workspaceId) return
      initial = false
      setItems(update.items)
    })
    void window.vide.browserDownloads(workspaceId).then(
      (rows) => {
        if (initial) setItems(rows)
      },
      (err) => {
        if (initial) setError(String(err))
      }
    )
    return () => {
      initial = false
      off()
    }
  }, [workspaceId])
  return { items: items.filter((item) => item.workspaceId === workspaceId), error }
}

export function DownloadsPanel({
  items,
  error,
  act
}: {
  items: BrowserDownload[]
  error?: string
  act: (action: DownloadAction, id?: string) => void
}) {
  return (
    <section
      aria-label="Workspace downloads"
      className="flex max-h-[40%] shrink-0 flex-col border-b border-zinc-800 bg-zinc-900 text-xs"
    >
      <div className="flex items-center justify-between px-3 py-2">
        <h3 className="font-medium">Downloads</h3>
        {items.some((item) => item.state !== 'progressing') && (
          <button className="text-zinc-400 hover:text-zinc-100" title="Keep files on disk" onClick={() => act('clear')}>
            Clear history
          </button>
        )}
      </div>
      {error && (
        <div role="alert" className="px-3 pb-3 text-red-300">
          {error}
        </div>
      )}
      {!error && !items.length && <p className="px-3 pb-3 text-zinc-400">No downloads in this workspace.</p>}
      <ul className="min-h-0 divide-y divide-zinc-800 overflow-y-auto">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate" title={item.savePath}>
                {item.filename}
              </div>
              <div className="mt-1 truncate text-zinc-400" title={new Date(item.startedAt).toLocaleString()}>
                {item.state === 'progressing'
                  ? 'Downloading'
                  : item.state === 'completed'
                    ? 'Completed'
                    : item.state === 'cancelled'
                      ? 'Cancelled'
                      : 'Interrupted'}
                {' · '}
                {size(item.receivedBytes)}
                {item.state === 'progressing' && item.totalBytes > 0 && ' of ' + size(item.totalBytes)}
              </div>
              {item.state === 'progressing' && (
                <progress
                  aria-label={item.filename}
                  className="mt-1 block h-1 w-full accent-sky-400"
                  value={item.totalBytes > 0 ? item.receivedBytes : undefined}
                  max={item.totalBytes || 1}
                />
              )}
            </div>
            {item.state === 'progressing' && (
              <button className="text-zinc-300 hover:text-white" onClick={() => act('cancel', item.id)}>
                Cancel
              </button>
            )}
            {item.state === 'completed' && (
              <>
                <button className="text-sky-300 hover:text-sky-100" onClick={() => act('open', item.id)}>
                  Open
                </button>
                <button className="text-zinc-300 hover:text-white" onClick={() => act('show', item.id)}>
                  Show in folder
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
