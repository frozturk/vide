import { FILE_CHUNK_BYTES } from '../../shared/fileShares'
import type { VideApi } from '../../shared/types'

// Ignore extensions and never render HTML or SVG as active documents.
function contentType(first: string) {
  if (first.startsWith('%PDF-')) return 'application/pdf'
  if (first.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (first.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(first)) return 'image/gif'
  if (first.startsWith('RIFF') && first.slice(8, 12) === 'WEBP') return 'image/webp'
  return 'application/octet-stream'
}

export async function receiveFile(id: string, read: VideApi['readShare'], signal: AbortSignal) {
  // The listed size may predate an edit. Pin the version only after View.
  const chunks: Blob[] = []
  let type = ''
  let version = ''
  let offset = 0
  while (true) {
    signal.throwIfAborted()
    const part = await read(id, offset)
    signal.throwIfAborted()
    const binary = atob(part.data)
    if (offset === 0) {
      version = part.version
      type = contentType(binary)
    }
    if (part.version !== version || binary.length !== Math.min(FILE_CHUNK_BYTES, part.size - offset))
      throw new Error('Shared file changed')
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
    chunks.push(new Blob([bytes]))
    offset += bytes.length
    if (offset === part.size) break
  }
  const blob = new Blob(chunks, { type })
  if (type !== 'application/octet-stream') return { blob }
  const limit = 512 * 1024
  const clipped = blob.size > limit
  const sample = await blob.slice(0, limit).arrayBuffer()
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: clipped })
    if (!text.includes('\0')) return { blob, text, clipped }
  } catch {
    // Non-UTF-8 files are still available for download.
  }
  return { blob }
}
