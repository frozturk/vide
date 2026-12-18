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
