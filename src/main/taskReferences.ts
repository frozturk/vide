import type { TaskReference, Workspace } from '../shared/types'

function label(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('Invalid task reference')
  }
  return value.trim()
}

export function parseReferences(value: unknown, limit = 8): TaskReference[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > limit) throw new Error('Expected up to ' + limit + ' task references')
  const seen = new Set<string>()
  const refs: TaskReference[] = []
  for (const raw of value) {
    const provider = label(raw?.provider, 64).toLowerCase()
    const type = raw.type
    if (type !== undefined && type !== 'issue' && type !== 'pr' && type !== 'other') throw new Error('Invalid task reference type')
    const id = label(raw?.id, 160)
    const title = label(raw?.title, 300)
    const url = new URL(label(raw?.url, 2048))
    if (!/^[\w.-]+$/.test(provider) || !/^https?:$/.test(url.protocol) || url.username || url.password) {
      throw new Error('Use a provider name and an HTTP or HTTPS task link without credentials')
    }
    if (seen.has(url.href)) continue
    seen.add(url.href)
    refs.push({ provider, id, title, url: url.href, ...(type && { type }) })
  }
  return refs
}

// Resumed Codex threads retain their original vide_start schema. A designated
// source line lets those threads supply the same metadata as newer threads.
export function startReferences(input: unknown, prompt: string): TaskReference[] {
  if (input != null) return parseReferences(input)
  const lines = prompt.matchAll(/^Reference: \[([\w.-]+):([^\]\r\n]+)\]\((https?:\/\/[^\s]+)\) ([^\r\n]+)$/gm)
  return parseReferences(Array.from(lines, ([, provider, id, url, title]) => ({ provider, id, url, title })))
}

function tokens(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

interface Candidate extends Pick<Workspace, 'name' | 'branch' | 'references'> {
  assignments?: string[]
}

export function matchReference(ref: TaskReference, workspace: Candidate): 'linked' | 'possible' | undefined {
  const saved = workspace.references ?? []
  if (saved.some((r) => r.url === ref.url)) return 'linked'
  if (saved.some((r) => r.provider === ref.provider && r.id === ref.id)) return 'possible'
  const id = tokens(ref.id)
  const title = tokens(ref.title)
  const evidence = [workspace.name, workspace.branch ?? '', ...(workspace.assignments ?? [])]
  for (const text of evidence) {
    const words = ' ' + tokens(text) + ' '
    // A bare number such as #42 is ambiguous across repositories. Token
    // boundaries keep ENG-12 distinct from ENG-123.
    const hasLink = text.split(/[\s()<>]+/).includes(ref.url)
    const hasId = /\p{L}/u.test(id) && /\d/.test(id) && words.includes(' ' + id + ' ')
    const hasTitle = title.length >= 8 && title.includes(' ') && words.includes(' ' + title + ' ')
    if (hasLink || hasId || hasTitle) return 'possible'
  }
}
