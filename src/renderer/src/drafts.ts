import { create } from 'zustand'
import { ATTACHMENT_LIMIT, type Attachment } from '../../shared/chat'
import type { Inventory } from '../../shared/types'

interface Draft {
  text: string
  textRevision: number
  files: Attachment[]
}
const empty: Draft = { text: '', textRevision: 0, files: [] }
let revision = 0
// Each renderer owns one draft per conversation, including across remounts.
// Only the presence of unsent content is reported to the desktop.
const useDrafts = create<Map<string, Draft>>(() => new Map())
function dirty(drafts: Map<string, Draft>) {
  for (const d of drafts.values()) if (d.files.length || d.text.trim()) return true
  return false
}

function commit(next: Map<string, Draft>) {
  const wasDirty = dirty(useDrafts.getState())
  const isDirty = dirty(next)
  useDrafts.setState(next, true)
  if (wasDirty !== isDirty) window.machines?.drafts(isDirty)
}

type Owners = Pick<Inventory, 'projects' | 'workerTabs' | 'workspaces' | 'agents'>

// Only a complete host snapshot can distinguish a deleted worker from a
// handoff. A chat:changed event can arrive before the new terminal appears.
export function reconcileDrafts(state: Owners) {
  if (!useDrafts.getState().size) return
  const keep = new Set(['chat-all', ...state.projects.map((p) => 'chat-' + p.id)])
  const workspaces = new Set(state.workspaces.map((w) => w.id))
  for (const tab of state.workerTabs) if (workspaces.has(tab.workspaceId)) keep.add('agent-' + tab.agentId)
  for (const agent of state.agents) keep.add('agent-' + agent.id)
  const next = new Map(useDrafts.getState())
  for (const key of next.keys()) if (!keep.has(key)) next.delete(key)
  if (next.size !== useDrafts.getState().size) commit(next)
}

function draftStore(kind: 'chat' | 'agent') {
  const key = (id: string) => kind + '-' + id
  const get = (id: string) => useDrafts.getState().get(key(id)) ?? empty
  function update(id: string, draft: Draft) {
    const next = new Map(useDrafts.getState())
    if (draft.text || draft.files.length) next.set(key(id), draft)
    else next.delete(key(id))
    commit(next)
  }
  return {
    get,
    useDraft: (id: string) => useDrafts((s) => s.get(key(id)) ?? empty),
    clear: (id: string) => update(id, empty),
    // Re-entering the same text after clearing a draft is a new edit.
    set: (id: string, text: string) => update(id, { ...get(id), text, textRevision: ++revision }),
    addFiles(id: string, added: Attachment[]) {
      const current = get(id)
      const files = [...current.files, ...added]
      if (files.length > 4 || new Blob(files.map((f) => f.data)).size > ATTACHMENT_LIMIT)
        throw new Error('Choose up to four files, 3 MB total including encoding.')
      update(id, { ...current, files })
    },
    removeFile(id: string, file: Attachment) {
      const current = get(id)
      update(id, { ...current, files: current.files.filter((f) => f !== file) })
    },
    // The user can edit the next message while this send is in flight.
    sent(id: string, submitted: Draft) {
      const current = get(id)
      update(id, {
        ...current,
        text: current.textRevision === submitted.textRevision ? '' : current.text,
        files: current.files.filter((f) => !submitted.files.includes(f))
      })
    }
  }
}

// The compact terminal and the native Chat worker share an agent ID.
export const agentDrafts = draftStore('agent')
export const chatDrafts = draftStore('chat')
