import { broadcast, broadcastTo } from './clients'
import { parseState, replyText, type Reply } from './agentHooks'
import { listSessions } from './litemux'
import { litemuxInfo } from './terminalSessions'

type Sources = ReadonlyMap<
  string,
  ReadonlyMap<string, { sessionName: string; kindId: string; exit?: unknown; p: { connected: boolean } }>
>
let titleTimer: ReturnType<typeof setInterval> | null = null
export const lastTitles = new Map<string, string>()
export const lastStates = new Map<string, string>()
export const lastReplies = new Map<string, Reply>()

// Sidebar-only clients still receive activity. A client with a broken
// attachment keeps its own disconnected status until metadata is replayed.
export function publishActivity(ptys: Sources, agentId: string, state: NonNullable<ReturnType<typeof parseState>>) {
  const clients = ptys.get(agentId)
  broadcastTo('pty:state', { agentId, ...state }, (id) => {
    const entry = clients?.get(id)
    return !entry || (!entry.exit && entry.p.connected)
  })
}

type SaveTitles = (titles: ReadonlyMap<string, string>) => void

export function startPolling(ptys: Sources, save: SaveTitles): void {
  if (titleTimer) return
  titleTimer = setInterval(
    () => void pollTitles(ptys, save).catch((error) => console.error('Title update failed', error)),
    1000
  )
}

async function pollTitles(ptys: Sources, save: SaveTitles): Promise<void> {
  const updates = new Map<string, string>()
  if (![...ptys.values()].some((clients) => [...clients.values()].some((entry) => !entry.exit && entry.p.connected)))
    return
  const sessions = new Map((await listSessions(litemuxInfo())).map((s) => [s.name, s]))
  for (const [agentId, clients] of ptys) {
    const entry = [...clients.values()].find((e) => !e.exit && e.p.connected)
    const session = entry && sessions.get(entry.sessionName)
    if (!session) continue
    if (session.replyAt > (lastReplies.get(agentId)?.at ?? 0)) {
      // Completion belongs to the Stop event even when the preview strips all of its text.
      const reply = { text: replyText(session.reply) ?? '', at: session.replyAt }
      lastReplies.set(agentId, reply)
      broadcast('pty:reply', { agentId, ...reply })
    }
    const state = parseState(session.state, entry.kindId)
    if (state && lastStates.get(agentId) !== session.state) {
      lastStates.set(agentId, session.state)
      publishActivity(ptys, agentId, state)
    }
    const raw = session.title.trim()
    const title = raw
      .replace(
        /^[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\s]+/u,
        ''
      )
      .trim()
    if (!title || lastTitles.get(agentId) === title) continue
    updates.set(agentId, title)
    broadcast('pty:title', { agentId, title })
  }
  if (updates.size) {
    save(updates)
    for (const [id, title] of updates) if (ptys.has(id)) lastTitles.set(id, title)
  }
}
