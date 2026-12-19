import { createRoot } from 'react-dom/client'
import type { ViewerOverlay } from '../viewerConnection'
import { PairDevice } from './PairDevice'

export function viewerOverlay(): ViewerOverlay {
  // A modal makes the app inert, including the previously focused xterm,
  // and restores focus when the connection recovers.
  const overlay = document.createElement('dialog')
  overlay.setAttribute('aria-label', 'Vide remote access')
  overlay.addEventListener('cancel', (event) => event.preventDefault())
  document.body.append(overlay)
  const root = createRoot(overlay)
  return (state, { confirm, reject, retry }) => {
    if (state.status === 'direct') {
      overlay.close()
      return root.render(null)
    }
    if (!overlay.open) overlay.showModal()
    root.render(
      <div className="fixed inset-0 z-[999] flex items-center justify-center bg-zinc-950 p-5 text-zinc-100">
        <section className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
          <h1 className="px-3 py-2 font-semibold">Vide · Remote access</h1>
          {state.status === 'incompatible' ? (
            <div className="px-3 py-2 text-sm text-zinc-300" role="status">
              <p>
                This tab and the host use different versions of Vide. Reload to update this tab. Unsent drafts will be
                lost.
              </p>
              <button
                className="mt-3 rounded-lg bg-zinc-100 px-3 py-2 font-medium text-zinc-950"
                onClick={() => location.reload()}
              >
                Reload Vide
              </button>
            </div>
          ) : (
            <PairDevice link={state} confirm={confirm} reject={reject} retry={retry} />
          )}
          <a href="/" className="block p-3 text-sm text-sky-400">
            Back to computers
          </a>
        </section>
      </div>
    )
  }
}
