import { expect, it, vi } from 'vitest'
import { FILE_CHUNK_BYTES } from '../../shared/fileShares'
import { receiveFile } from './sharedFile'

it('receives UTF-8 across chunks and treats active documents as plain text', async () => {
  const input = '<script>'.padEnd(FILE_CHUNK_BYTES - 1) + '🌍'
  const bytes = new TextEncoder().encode(input)
  const result = await receiveFile(
    'id',
    async (_, offset) => ({
      data: Buffer.from(bytes.slice(offset, offset + FILE_CHUNK_BYTES)).toString('base64'),
      version: 'v1',
      size: bytes.length
    }),
    new AbortController().signal
  )
  expect(result.blob.type).toBe('application/octet-stream')
  expect(result.text).toBe(input)
})

it('rejects mixed versions and stops pulling after a cancelled preview', async () => {
  const controller = new AbortController()
  const first = { version: 'v1', size: FILE_CHUNK_BYTES + 1, data: 'A'.repeat((FILE_CHUNK_BYTES / 3) * 4) }
  const read = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ ...first, data: 'AA==', version: 'v2' })
  await expect(receiveFile('id', read, controller.signal)).rejects.toThrow('changed')
  const cancel = vi.fn(async () => {
    controller.abort()
    return first
  })
  await expect(receiveFile('id', cancel, controller.signal)).rejects.toThrow()
  expect(cancel).toHaveBeenCalledOnce()
})
