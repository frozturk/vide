import { useEffect, useState } from 'react'
import type { FileOffer } from '../../../shared/fileShares'
import { closeDialog } from '../actions'
import { receiveFile } from '../sharedFile'
import { useStore } from '../store'

export function SharesButton() {
  const count = useStore((s) => s.sharedFiles.length)
  if (!count) return null
  return (
    <button
      className="sticky left-0 z-10 shrink-0 rounded-md bg-sky-950 px-2 py-1 text-xs font-medium text-sky-200 hover:bg-sky-900"
      onClick={() => useStore.setState({ dialog: { kind: 'shares' } })}
    >
      Shared files · {count}
    </button>
  )
}

export function SharesDialog() {
  const open = useStore((s) => s.dialog?.kind === 'shares')
  return open ? <FileList /> : null
}

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
}

function FileList() {
  const files = useStore((s) => s.sharedFiles)
  const [selected, select] = useState<string>()
  const file = files.find((item) => item.id === selected)
  return (
    <div
      className="sheet-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onMouseDown={closeDialog}
    >
      <section
        role="dialog"
        aria-label="Shared files"
        className="sheet-panel flex max-h-[85vh] w-[760px] max-w-full flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 text-sm shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex items-center gap-3 border-b border-zinc-800 px-5 py-3">
          {file && (
            <button className="text-sky-300" onClick={() => select(undefined)}>
              Back
            </button>
          )}
          <h2 className="flex-1 truncate font-semibold">{file?.name ?? 'Shared files'}</h2>
          <button autoFocus className="rounded-lg px-2 py-1 text-zinc-400 hover:bg-zinc-800" onClick={closeDialog}>
            Close
          </button>
        </header>
        {file ? (
          <Preview key={file.id} file={file} />
        ) : (
          <div className="overflow-auto px-5 py-3">
            {!files.length && <p className="py-2 text-zinc-400">No files are currently shared.</p>}
            {files.map((item) => (
              <div key={item.id} className="flex items-center gap-4 border-b border-zinc-800 py-3 last:border-0">
                <div className="min-w-0 flex-1">
                  <div className="break-all">{item.name}</div>
                  <div className="mt-1 text-xs text-zinc-400">
                    {size(item.size)} · Expires at {new Date(item.expiresAt).toLocaleTimeString()}
                  </div>
                </div>
                <button
                  className="rounded-lg bg-zinc-800 px-4 py-2 font-medium text-sky-300 hover:bg-zinc-700"
                  onClick={() => select(item.id)}
                >
                  View
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function Preview({ file }: { file: FileOffer }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof receiveFile>>>()
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  const { id } = file
  useEffect(() => {
    const controller = new AbortController()
    void receiveFile(id, window.vide.readShare, controller.signal).then(setResult, () => {
      if (!controller.signal.aborted) setError('Could not receive this file. Go back and try again.')
    })
    return () => controller.abort()
  }, [id])
  useEffect(() => {
    if (!result) return
    const download = URL.createObjectURL(result.blob)
    setUrl(download)
    return () => URL.revokeObjectURL(download)
  }, [result])
  return (
    <>
      <div className="min-h-0 overflow-auto bg-zinc-950 p-4">
        {error ? (
          <p role="alert">{error}</p>
        ) : !result || !url ? (
          <p role="status">Receiving {size(file.size)}…</p>
        ) : result.blob.type === 'application/pdf' && navigator.pdfViewerEnabled ? (
          <iframe className="h-[60vh] w-full" title={file.name} src={url} />
        ) : result.blob.type.startsWith('image/') ? (
          <img
            className="mx-auto max-h-[60vh]"
            src={url}
            alt={file.name}
            onError={() => setError('Unable to preview this image.')}
          />
        ) : result.text !== undefined ? (
          <>
            <pre className="select-text whitespace-pre-wrap break-all text-xs leading-relaxed">
              {result.text || 'Empty file'}
            </pre>
            {result.clipped && (
              <p className="mt-4 text-zinc-400">Showing the first 512 KiB. Download for the full file.</p>
            )}
          </>
        ) : (
          <p>No preview available for this file type.</p>
        )}
      </div>
      {result && url && (
        <a className="self-end px-5 py-4 font-medium text-sky-300" href={url} download={file.name}>
          Download · {size(result.blob.size)}
        </a>
      )}
    </>
  )
}
