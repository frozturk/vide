import { createRoot } from 'react-dom/client'
import type { ViewerOverlay } from '../viewerConnection'
import { PairDevice } from './PairDevice'

export function viewerOverlay(): ViewerOverlay {
  const overlay = document.createElement('div')
  document.body.append(overlay)
  const root = createRoot(overlay)
  return (state, { confirm, reject, retry }) => {
    if (state.status === 'direct') return root.render(null)
    root.render(
      <div className="fixed inset-0 z-[999] flex items-center justify-center bg-zinc-950 p-5 text-zinc-100">
        <section className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
          <h1 className="px-3 py-2 font-semibold">Vide · Remote access</h1>
          <PairDevice link={state} confirm={confirm} reject={reject} retry={retry} />
          <a href="/" className="block p-3 text-sm text-sky-400">
            Back to computers
          </a>
        </section>
      </div>
    )
  }
}
