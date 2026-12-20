import { runtime } from './runtime'
import { lazy, Suspense } from 'react'
import { useStore } from './store'
import { Chat, ChatBar } from './components/Chat'
import { TopBar } from './components/TopBar'
import { RAIL_WIDTH } from '../../shared/layout'
import { EmptyState, TerminalPane } from './components/TerminalPane'
import { AgentStrip } from './components/AgentStrip'
import { SpawnDialog } from './components/SpawnDialog'
import { CloseDialog } from './components/CloseDialog'
import { ScriptDialog } from './components/ScriptDialog'
import { SettingsOverlay } from './components/SettingsOverlay'
import { CommandPalette } from './components/CommandPalette'
import { Spinner } from './components/Spinner'
import { KeyBar } from './components/KeyBar'
import { BrowserPane } from './components/BrowserPane'
import { SharesDialog } from './components/SharedFiles'
import { Composer } from './components/Composer'

const DiffOverlay = lazy(() => import('./components/DiffOverlay').then((m) => ({ default: m.DiffOverlay })))

export default function App(): React.JSX.Element {
  const chat = useStore((s) => s.chatScope)
  const booting = useStore((s) => s.booting)
  const diffOpen = useStore((s) => s.overlay === 'diff')
  const pinned = useStore((s) => s.panelPinned)
  const panelWidth = useStore((s) => s.panelWidth)
  const compact = useStore((s) => s.compact)
  const mobileWelcome = useStore((s) => !runtime.local && s.compact && !s.agents.length && s.chatScope === 'all')
  const dock = useStore((s) => (s.compact && !runtime.local ? s.selectedId : null))
  const reconnecting = useStore((s) => s.connection === 'reconnecting')

  return (
    <div className="relative h-full w-full overflow-hidden bg-zinc-950 text-zinc-200">
      {chat ? <ChatBar scope={chat} /> : <TopBar />}
      <div
        hidden={!!chat}
        style={{
          position: 'absolute',
          inset: compact
            ? `var(--toolbar-h) 0 ${dock ? 'var(--dock-h)' : '0px'} 0`
            : `var(--toolbar-h) 0 0 ${pinned ? RAIL_WIDTH + panelWidth : RAIL_WIDTH}px`,
          transition: 'left 150ms'
        }}
      >
        <TerminalPane />
      </div>
      {chat && (
        <div
          className="absolute inset-x-0"
          style={{
            top: 'var(--toolbar-h)',
            bottom: 'var(--kb-h)',
            left: compact ? 0 : RAIL_WIDTH + (pinned ? panelWidth : 0)
          }}
        >
          <Chat key={chat} scope={chat}>
            {mobileWelcome && <EmptyState />}
          </Chat>
        </div>
      )}
      {!chat && dock && (
        <div className="dock fixed inset-x-0 z-30 bg-gradient-to-t from-zinc-950 from-60% to-transparent">
          <Composer key={dock} agentId={dock} />
          <KeyBar agentId={dock} />
        </div>
      )}
      {reconnecting && (
        <div
          className="fixed left-1/2 z-[70] flex -translate-x-1/2 items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-900/95 px-3.5 py-1.5 text-xs text-zinc-300 shadow-xl backdrop-blur"
          style={{ top: 'calc(var(--toolbar-h) + 10px)', animation: 'pill-in 220ms var(--ease-out)' }}
        >
          <Spinner size={11} />
          Reconnecting…
        </div>
      )}
      <BrowserPane />
      <AgentStrip />
      {diffOpen && (
        <Suspense fallback={null}>
          <DiffOverlay />
        </Suspense>
      )}
      <SharesDialog />
      <SpawnDialog />
      <CloseDialog />
      <ScriptDialog />
      <SettingsOverlay />
      <CommandPalette />
      {booting && (
        <div className="fixed inset-0 z-60 flex flex-col items-center justify-center gap-3 bg-zinc-950">
          <Spinner size={22} />
          <span className="text-xs text-zinc-500">restoring agents…</span>
        </div>
      )}
    </div>
  )
}
