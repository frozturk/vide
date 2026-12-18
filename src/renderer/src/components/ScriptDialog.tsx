import { useEffect, useRef, useState } from 'react'
import type { ChatApproval } from '../../../shared/chat'
import { useStore } from '../store'
import { Decision } from './ChatCards'

// Manual workspace operations stay on the initiating device. Chat delegates
// show the same card in their conversation instead.
export function ScriptDialog(): React.JSX.Element | null {
  const [cards, setCards] = useState<ChatApproval[]>([])
  const dialog = useRef<HTMLDialogElement>(null)
  const reconnecting = useStore((s) => s.connection === 'reconnecting')
  useEffect(
    () =>
      window.vide.onScriptPrompt(({ id, card }) => {
        setCards((items) => (card ? [...items, card] : items.filter((item) => item.id !== id)))
      }),
    []
  )
  useEffect(() => {
    if (reconnecting) setCards([])
  }, [reconnecting])
  const card = cards[0]
  useEffect(() => {
    if (card) dialog.current?.showModal()
  }, [card])
  if (!card) return null
  const decide = (value: string | boolean) => {
    void window.vide
      .scriptDecide(card.id, value)
      .catch(() => setCards((items) => items.filter((item) => item.id !== card.id)))
  }
  return (
    <dialog
      ref={dialog}
      aria-label={card.title}
      onCancel={(event) => {
        event.preventDefault()
        decide(false)
      }}
      className="m-auto max-h-[90dvh] w-[min(460px,92vw)] overflow-auto rounded-2xl bg-transparent text-zinc-100 shadow-xl backdrop:bg-black/70"
    >
      {card.script === 'discard' ? (
        <section className="bg-zinc-900 p-5">
          <h3 className="font-medium">{card.title}</h3>
          <p className="my-4 whitespace-pre-wrap text-sm text-zinc-300 [overflow-wrap:anywhere]">{card.text}</p>
          <div className="flex justify-end gap-3 text-sm">
            <button autoFocus onClick={() => decide(false)}>
              Cancel
            </button>
            <button
              className="rounded-lg bg-red-700 px-3 py-2"
              disabled={reconnecting}
              onClick={() => decide('discard')}
            >
              Discard changes and delete
            </button>
          </div>
        </section>
      ) : (
        <Decision key={card.id} card={card} disabled={reconnecting} decide={decide} />
      )}
    </dialog>
  )
}
