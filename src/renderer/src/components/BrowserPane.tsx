import { runtime } from '../runtime'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BrowserSnapshot } from '../../../shared/types'
import { browserObscured, useStore } from '../store'
import { Resizer } from './Resizer'
import { DownloadsPanel, useBrowserDownloads } from './BrowserDownloads'
import { browserLoadError, type BrowserShortcut } from '../../../shared/browser-shortcuts'
import { dispatch } from '../shortcuts'

const empty: BrowserSnapshot = { tabs: [], active: {} }

export function BrowserPane(): React.JSX.Element | null {
  const workspaceId = useStore((s) => s.selectedWorkspaceId)
  const open = useStore((s) => s.machineActive && s.browserOpen && !s.chatScope)
  const fraction = useStore((s) => s.browserFraction)
  const obscured = useStore(browserObscured)
  const [snapshot, setSnapshot] = useState(empty)
  const [address, setAddress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const addressInput = useRef<HTMLInputElement>(null)
  const activeTab = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const tabs = snapshot.tabs.filter((t) => t.workspaceId === workspaceId)
  const active = tabs.find((t) => t.id === snapshot.active[workspaceId ?? ''])
  const visible = runtime.canBrowseWorkspace && open && !!workspaceId
  const [showDownloads, setShowDownloads] = useState(false)
  const downloads = useBrowserDownloads(visible ? workspaceId : null)
  const downloading = downloads.items.some((item) => item.state === 'progressing')
  const run = (operation: Promise<unknown>): void => {
    setError(null)
    void operation.catch((err) => setError(String(err.message ?? err)))
  }

  useEffect(() => {
    if (!runtime.canBrowseWorkspace) return
    const receive = (state: BrowserSnapshot): void => {
      setSnapshot(state)
      useStore.setState({ browserTabs: state.tabs })
    }
    const off = window.vide.onBrowserState(receive)
    const keys = window.vide.onBrowserShortcut(dispatch)
    void window.vide
      .browserSnapshot()
      .then(receive)
      .catch((err) => setError(String(err)))
    return () => {
      off()
      keys()
    }
  }, [])
  useEffect(() => {
    setAddress(null)
    setError(null)
  }, [active?.id, workspaceId])
  useLayoutEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [visible, active?.id, active?.title, tabs.length, fraction])
  useEffect(() => {
    if (!runtime.canBrowseWorkspace) return
    const update = (): void => {
      const rect = viewport.current?.getBoundingClientRect()
      void window.vide
        .browserLayout({
          workspaceId,
          visible: visible && !obscured && !dragging && !!active && !active.error,
          x: rect?.x ?? 0,
          y: rect?.y ?? 0,
          width: rect?.width ?? 1,
          height: rect?.height ?? 1
        })
        .catch(() => {})
    }
    update()
    const observer = new ResizeObserver(update)
    if (viewport.current) observer.observe(viewport.current)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [workspaceId, visible, obscured, dragging, active?.id, active?.error, fraction])

  useEffect(() => {
    if (!visible || !workspaceId) return
    const onShortcut = (event: Event): void => {
      const action = (event as CustomEvent<BrowserShortcut>).detail
      if (action === 'browser-address') {
        addressInput.current?.focus()
        addressInput.current?.select()
      } else if (action === 'browser-new-tab') run(window.vide.browserOpen(workspaceId))
      else if (action === 'browser-close-tab' && active) run(window.vide.browserClose(workspaceId, active.id))
      else if (action === 'browser-reload' && active) run(window.vide.browserCommand(workspaceId, active.id, 'reload'))
    }
    window.addEventListener('vide:browser-shortcut', onShortcut)
    return () => window.removeEventListener('vide:browser-shortcut', onShortcut)
  }, [visible, workspaceId, active?.id])

  if (!visible) return null
  const command = (action: string, value?: string): void => {
    if (active) run(window.vide.browserCommand(workspaceId!, active.id, action, value))
  }
  const navigate = (): void => {
    const url = address?.trim()
    if (!url) return
    if (active) command('navigate', url)
    else run(window.vide.browserOpen(workspaceId!, url))
    setAddress(null)
  }
  return (
    <section
      data-browser-pane
      aria-label="Workspace browser"
      className="fixed bottom-0 right-0 z-10 flex flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl"
      style={{ top: 'var(--toolbar-h)', width: `${fraction * 100}%` }}
    >
      <Resizer
        onStart={() => setDragging(true)}
        onEnd={() => setDragging(false)}
        onDrag={(x) => {
          const next = Math.min(0.85, Math.max(0.25, (window.innerWidth - x) / window.innerWidth))
          useStore.setState({ browserFraction: next })
          localStorage.setItem('browserFraction', String(next))
        }}
        style={{ position: 'absolute', top: 0, bottom: 0, left: -4, width: 8 }}
      />
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-900 px-2 text-xs">
        <div
          className="no-scrollbar flex min-w-0 items-center gap-1 self-stretch overflow-x-auto overflow-y-hidden"
          onWheel={(e) => {
            if (e.deltaX || e.shiftKey || e.ctrlKey) return
            e.currentTarget.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : 1)
          }}
        >
          {tabs.map((t) => (
            <div
              key={t.id}
              ref={t.id === active?.id ? activeTab : null}
              className={`flex max-w-44 shrink-0 items-center rounded px-2 py-1 ${t.id === active?.id ? 'bg-zinc-700' : 'text-zinc-400'}`}
            >
              <button className="truncate" onClick={() => run(window.vide.browserSelect(workspaceId!, t.id))}>
                {t.title || (t.url === 'about:blank' ? 'New tab' : t.url)}
              </button>
              <button
                className="ml-2"
                aria-label={`Close ${t.title || 'tab'}`}
                onClick={() => run(window.vide.browserClose(workspaceId!, t.id))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button
          aria-label="New browser tab"
          className="shrink-0 px-2"
          onClick={() => run(window.vide.browserOpen(workspaceId!))}
        >
          +
        </button>
        <button
          aria-label="Hide browser"
          className="ml-auto shrink-0 px-2"
          onClick={() => useStore.setState({ browserOpen: false })}
        >
          ×
        </button>
      </div>
      <form
        className="flex h-9 shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-2 text-xs"
        onSubmit={(e) => {
          e.preventDefault()
          navigate()
        }}
      >
        <button
          type="button"
          aria-label="Back"
          disabled={!active?.canGoBack}
          className="disabled:opacity-30"
          onClick={() => command('back')}
        >
          ←
        </button>
        <button
          type="button"
          aria-label="Forward"
          disabled={!active?.canGoForward}
          className="disabled:opacity-30"
          onClick={() => command('forward')}
        >
          →
        </button>
        <button type="button" aria-label="Reload" onClick={() => command('reload')}>
          ↻
        </button>
        <input
          ref={addressInput}
          aria-label="Browser address"
          className="min-w-0 flex-1 rounded bg-zinc-800 px-2 py-1 outline-none focus:ring-1 focus:ring-zinc-500"
          placeholder="Enter a URL"
          value={address ?? (active?.url === 'about:blank' ? '' : active?.url) ?? ''}
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => setAddress(null)}
        />
        {active?.loading && (
          <span aria-label="Loading" className="animate-pulse">
            …
          </span>
        )}
        <button
          type="button"
          title={active?.viewport ? `Phone view ${active.viewport.width}×${active.viewport.height}` : 'Phone view'}
          aria-pressed={Boolean(active?.viewport)}
          disabled={!active}
          className={`rounded px-1 disabled:opacity-30 ${active?.viewport ? 'bg-zinc-700 text-zinc-100' : ''}`}
          onClick={() => command('viewport', active?.viewport ? 'off' : '390x844')}
        >
          <svg
            aria-hidden="true"
            className="h-3.5 w-3.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
          >
            <rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />
            <path d="M7 12.5h2" strokeLinecap="round" />
          </svg>
        </button>
        <button
          type="button"
          title={downloading ? 'Download in progress' : 'Downloads'}
          aria-label="Downloads"
          aria-expanded={showDownloads}
          className={`relative rounded p-1 ${showDownloads ? 'bg-zinc-700 text-zinc-100' : ''}`}
          onClick={() => setShowDownloads(!showDownloads)}
        >
          <svg
            aria-hidden="true"
            className="h-3.5 w-3.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M8 1.5V10m-3.5-3.5L8 10l3.5-3.5M2 11v2.5h12V11" />
          </svg>
          {downloading && <span className="absolute right-0 top-0 h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />}
        </button>
        <button type="button" title="Developer tools" onClick={() => command('devtools')}>
          ⌥
        </button>
      </form>
      {showDownloads && (
        <DownloadsPanel
          {...downloads}
          act={(action, id) => run(window.vide.browserDownload(workspaceId!, action, id))}
        />
      )}
      {error && (!active?.error || showDownloads) && (
        <div role="alert" className="bg-red-950 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}
      <div ref={viewport} className="min-h-0 flex-1">
        {active?.error ? (
          <div role="alert" className="p-6 text-sm text-red-300">
            {browserLoadError(active.error)}
            <button className="ml-3 underline" onClick={() => command('reload')}>
              Retry
            </button>
          </div>
        ) : (
          !active && (
            <div className="p-6 text-sm text-zinc-500">Enter a URL or open a local server to start browsing.</div>
          )
        )}
      </div>
    </section>
  )
}
