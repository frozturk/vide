export const MAX_FILE_BYTES = 8 * 1024 * 1024
export const MAX_SHARES = 32
// Pull one chunk at a time to leave room for interactive terminal traffic.
export const FILE_CHUNK_BYTES = 192 * 1024

export interface FileOffer {
  id: string
  name: string
  size: number
  expiresAt: number
}

export interface FileChunk {
  data: string
  size: number
  version: string
}
