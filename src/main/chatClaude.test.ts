import { randomUUID } from 'crypto'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readClaudeHistory } from './chatClaude'

const id = randomUUID()
const signal = new AbortController().signal
let dir: string
let cwd: string
let projects: string
let transcript: string

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vide-claude-')))
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
  cwd = join(dir, 'my repo')
  projects = join(dir, 'projects')
  mkdirSync(cwd)
  mkdirSync(join(projects, 'custom-project'), { recursive: true })
  transcript = join(projects, 'custom-project', id + '.jsonl')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function record(type: string, content: unknown, props?: object): string {
  return JSON.stringify({ type, sessionId: id, cwd, message: { role: type, content }, ...props }) + '\n'
}

it('reads only visible messages, commands and text results for this workspace and session', async () => {
  writeFileSync(
    transcript,
    [
      record('user', 'Check the build'),
      record('assistant', [
        { type: 'thinking', thinking: 'hidden' },
        { type: 'text', text: 'Checking' },
        { type: 'tool_use', name: 'Bash', input: { command: 'npm test', other: 'hidden' } }
      ]),
      record('user', [
        {
          type: 'tool_result',
          is_error: true,
          content: [
            { type: 'image', data: 'hidden' },
            { type: 'text', text: 'Missing dependency' }
          ]
        }
      ]),
      record('assistant', [{ type: 'tool_use', name: 'Edit', input: { file_path: 'file.ts', new_string: 'hidden' } }]),
      record('user', [{ type: 'tool_result', content: 'updated' }]),
      record('user', 'hidden', { cwd: dir }),
      record('assistant', 'hidden', { sessionId: randomUUID() }),
      record('assistant', 'hidden', { isSidechain: true }),
      record('user', 'hidden', { isMeta: true }),
      record('system', 'hidden'),
      record('assistant', 'Ready'),
      '{"type":"unfinished'
    ].join('')
  )
  expect((await readClaudeHistory(cwd, id, undefined, signal, transcript)).events).toEqual([
    { kind: 'user', text: 'Check the build' },
    { kind: 'assistant', text: 'Checking' },
    { kind: 'tool', text: 'Bash · npm test' },
    { kind: 'result', text: 'Error: Missing dependency' },
    { kind: 'tool', text: 'Edit · file.ts' },
    { kind: 'result', text: 'updated' },
    { kind: 'assistant', text: 'Ready' }
  ])
})

it('finds older sessions without hints and pages backwards across live appends and large UTF-8 records', async () => {
  const project = join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(project)
  const file = join(project, id + '.jsonl')
  const messages = ['early', '京都'.repeat(36000), 'middle', '🌙'.repeat(29000), 'last']
  writeFileSync(file, messages.map((m) => record('assistant', m)).join(''))
  let page = await readClaudeHistory(cwd, id, undefined, signal)
  expect(page.cursor).toBeTruthy()
  const found = [...page.events]
  appendFileSync(file, record('user', 'newer than snapshot'))
  while (page.cursor) {
    page = await readClaudeHistory(cwd, id, page.cursor, signal)
    found.unshift(...page.events)
  }
  expect(found.map((e) => e.text)).toEqual(messages)
})

it('accepts a nested session transcript and rejects mismatched paths, truncated pages and aborted reads', async () => {
  const nested = join(projects, 'custom-project', id)
  mkdirSync(nested)
  const path = join(nested, 'transcript.jsonl')
  writeFileSync(path, record('user', 'a'.repeat(140000)) + record('assistant', 'ok'))
  const first = await readClaudeHistory(cwd, id, undefined, signal, path)
  expect(first.events).toEqual([{ kind: 'assistant', text: 'ok' }])
  expect(first.cursor).toBeTruthy()
  writeFileSync(path, '')
  await expect(readClaudeHistory(cwd, id, first.cursor, signal, path)).rejects.toThrow('unavailable')
  await expect(readClaudeHistory(cwd, randomUUID(), undefined, signal, path)).rejects.toThrow('unavailable')
  const outside = join(dir, id + '.jsonl')
  writeFileSync(outside, record('user', 'outside'))
  await expect(readClaudeHistory(cwd, id, undefined, signal, outside)).rejects.toThrow('unavailable')
  if (process.platform !== 'win32') {
    symlinkSync(outside, transcript)
    await expect(readClaudeHistory(cwd, id, undefined, signal, transcript)).rejects.toThrow('unavailable')
  }
  await expect(readClaudeHistory(cwd, id, undefined, AbortSignal.abort(), path)).rejects.toThrow()
})
