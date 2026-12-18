import type { VideStore } from './store'
import type { Attachment } from '../../shared/chat'

// Draft contents stay in the renderer that owns the composer.
const texts = new Map<string, string>()
const attachments = new Map<string, Attachment[]>()
let reported = false
function changed() {
  const dirty = texts.size > 0 || attachments.size > 0
  if (dirty === reported) return
  reported = dirty
  window.machines?.drafts(dirty)
}

type Owners = Pick<VideStore, 'projects' | 'workerTabs' | 'workspaces'>

// A deleted project, workspace or cleared worker thread no longer has a
// composer from which its draft could be sent or cleared.
export function reconcileDrafts(state: Owners, previous: Owners) {
  if (
    !reported ||
    (state.projects === previous.projects &&
      state.workerTabs === previous.workerTabs &&
      state.workspaces === previous.workspaces)
  )
    return
  const keep = new Set(['chat-all', ...state.projects.map((p) => 'chat-' + p.id)])
  const workspaces = new Set(state.workspaces.map((w) => w.id))
  for (const tab of state.workerTabs) if (workspaces.has(tab.workspaceId)) keep.add('worker-' + tab.agentId)
  for (const key of texts.keys()) if (!keep.has(key)) texts.delete(key)
  for (const key of attachments.keys()) if (!keep.has(key)) attachments.delete(key)
  changed()
}

export function draftStore(kind: 'chat' | 'worker') {
  const key = (id: string) => kind + '-' + id
  return {
    get: (id: string) => texts.get(key(id)) ?? '',
    set(id: string, text: string) {
      if (text.trim()) texts.set(key(id), text)
      else texts.delete(key(id))
      changed()
    },
    files: (id: string) => attachments.get(key(id)) ?? [],
    setFiles(id: string, files: Attachment[]) {
      if (files.length) attachments.set(key(id), files)
      else attachments.delete(key(id))
      changed()
    }
  }
}
