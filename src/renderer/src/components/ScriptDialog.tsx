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
  useEffect(() => window.vide.onScriptPrompt(({ id, card }) => {
    setCards((items) => card ? [...items, card] : items.filter((item) => item.id !== id))
  }), [])
  useEffect(() => { if (reconnecting) setCards([]) }, [reconnecting])
  const card = cards[0]
  useEffect(() => { if (card) dialog.current?.showModal() }, [card])
  if (!card) return null
  const decide = (value: string | boolean) => {
    void window.vide.scriptDecide(card.id, value).catch(() => setCards((items) => items.filter((item) => item.id !== card.id)))
  }
  return <dialog ref={dialog} aria-label="Workspace script" onCancel={(event) => { event.preventDefault(); decide(false) }}
    className="m-auto max-h-[90dvh] w-[min(460px,92vw)] overflow-auto rounded-2xl bg-transparent text-zinc-100 shadow-xl backdrop:bg-black/70">
    <Decision key={card.id} card={card} disabled={reconnecting} decide={decide} />
  </dialog>
}
