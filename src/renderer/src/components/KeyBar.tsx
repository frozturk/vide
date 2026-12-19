import { useEffect, useRef } from 'react'
import { readyTerminal, useStore } from '../store'
import { terminals } from '../terminals'

type Key = {
  label: React.ReactNode
  aria: string
  send?: string | ((appCursor: boolean) => string)
  repeat?: boolean
  action?: 'ctrl' | 'paste'
  wide?: boolean
}

const arrow = (dir: string) => (appCursor: boolean) => `\x1b${appCursor ? 'O' : '['}${dir}`

const KEYS: Key[] = [
  { label: 'esc', aria: 'Escape', send: '\x1b' },
  { label: '↑', aria: 'Up', send: arrow('A'), repeat: true },
  { label: '↓', aria: 'Down', send: arrow('B'), repeat: true },
  { label: '⏎', aria: 'Enter', send: '\r', wide: true },
  { label: '⌫', aria: 'Backspace', send: '\x7f', repeat: true },
  { label: '←', aria: 'Left', send: arrow('D'), repeat: true },
  { label: '→', aria: 'Right', send: arrow('C'), repeat: true },
  { label: '⇧tab', aria: 'Shift Tab', send: '\x1b[Z' },
  { label: 'tab', aria: 'Tab', send: '\t' },
  { label: '/', aria: 'Slash', send: '/' },
  { label: 'del', aria: 'Delete', send: '\x1b[3~', repeat: true },
  { label: 'ctrl', aria: 'Control modifier', action: 'ctrl' },
  { label: '^C', aria: 'Interrupt', send: '\x03' },
  {
    label: (
      <svg
        className="h-4 w-4"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      >
        <rect x="3.5" y="3" width="9" height="11" rx="1.5" />
        <path d="M6 3V2h4v1" />
      </svg>
    ),
    aria: 'Paste',
    action: 'paste'
  }
]

function haptic(): void {
  try {
    navigator.vibrate?.(8)
  } catch {
    return
  }
}

export function KeyBar({ agentId }: { agentId: string }): React.JSX.Element {
  const view = useStore((s) => readyTerminal(s, agentId))
  const ctrlArmed = useStore((s) => s.ctrlArmed)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const stop = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => stop, [view])

  const fire = (key: Key): void => {
    const entry = terminals.get(agentId)
    if (!entry || !view || readyTerminal(useStore.getState(), agentId) !== view) return
    if (key.action === 'ctrl') return useStore.setState({ ctrlArmed: !useStore.getState().ctrlArmed })
    if (key.action === 'paste') {
      void window.vide.clipboardReadText().then((text) => {
        if (text && readyTerminal(useStore.getState(), agentId) === view) entry.term.paste(text)
      })
      return
    }
    const data = typeof key.send === 'function' ? key.send(entry.term.modes.applicationCursorKeysMode) : key.send
    if (data) window.vide.ptyInput(agentId, data)
  }

  const press = (key: Key): void => {
    if (!view) return
    haptic()
    fire(key)
    if (!key.repeat) return
    const loop = (delay: number): void => {
      timer.current = setTimeout(() => {
        fire(key)
        loop(55)
      }, delay)
    }
    loop(380)
  }

  return (
    <div>
      <div className="no-scrollbar mx-auto flex h-11 max-w-2xl items-center gap-1.5 overflow-x-auto px-3">
        {KEYS.map((key) => {
          const armed = key.action === 'ctrl' && ctrlArmed
          return (
            <button
              key={key.aria}
              disabled={!view}
              aria-label={key.aria}
              aria-pressed={key.action === 'ctrl' ? armed : undefined}
              onPointerDown={(e) => {
                e.preventDefault()
                press(key)
              }}
              onPointerUp={stop}
              onPointerLeave={stop}
              onPointerCancel={stop}
              onContextMenu={(e) => e.preventDefault()}
              className={`flex h-8 shrink-0 select-none items-center justify-center rounded-full font-mono text-[12px] tracking-tight transition-[transform,background-color,color] duration-100 active:scale-90 ${key.wide ? 'min-w-12 px-3.5' : 'min-w-9 px-3'} ${
                armed
                  ? 'bg-white text-black'
                  : 'bg-white/[0.06] text-zinc-400 ring-1 ring-inset ring-white/[0.06] active:bg-white/[0.12] active:text-zinc-100'
              }`}
            >
              {key.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
