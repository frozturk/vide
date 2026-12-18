import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { readFile, stat } from 'fs/promises'
import { basename, join } from 'path'
import { stripVTControlCharacters } from 'util'
import { scriptDecision, type ChatApproval } from '../shared/chat'
import type { Ask } from './chatJobs'
import { post } from './clients'

type Phase = 'setup' | 'teardown'
export interface ScriptChat {
  ask: Ask
  signal: AbortSignal
  progress(text: string): void
}

const trusted = new Map<string, string>()
const manual = new Map<string, { clientId: string; decide(value: boolean | string): void }>()
const running = new Set<AbortController>()
const busy = new Set<string>()

export function decideScript(clientId: string, id: string, value: boolean | string): void {
  const request = manual.get(id)
  if (!request || request.clientId !== clientId) throw new Error('Script request expired')
  request.decide(value)
}

export function cancelScripts(clientId?: string): void {
  for (const request of manual.values()) if (!clientId || request.clientId === clientId) request.decide(false)
  if (!clientId) {
    for (const controller of running) controller.abort()
    trusted.clear()
  }
}

function show(clientId: string, card: Omit<ChatApproval, 'id'>, decide: (value: string | boolean) => void): () => void {
  const id = randomUUID()
  const close = () => {
    if (!manual.delete(id)) return
    clearTimeout(timeout)
    post(clientId, 'script:prompt', { id })
  }
  const timeout = setTimeout(() => {
    close()
    decide(false)
  }, 15 * 60_000)
  manual.set(id, {
    clientId,
    decide: (value) => {
      if (!scriptDecision(card.script, value)) throw new Error('Invalid script decision')
      close()
      decide(value)
    }
  })
  if (!post(clientId, 'script:prompt', { id, card: { ...card, id } })) manual.get(id)?.decide(false)
  return close
}

export function confirmDiscard(clientId: string, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    show(
      clientId,
      {
        script: 'discard',
        title: 'Delete worktree and discard local changes?',
        text:
          path + '\n\nThis permanently removes local edits, untracked and ignored files. The Git branch will be kept.'
      },
      (value) => {
        if (value === 'discard') resolve()
        else reject(new Error('Deletion cancelled. Worktree kept.'))
      }
    )
  })
}

async function configured(root: string, phase: Phase): Promise<string | undefined> {
  const file = join(root, '.vide', 'config.json')
  let raw: string
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > 64 * 1024) throw new Error('Expected a file up to 64 KB')
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new Error('Cannot read .vide/config.json. Check the file and its size (64 KB maximum).')
  }
  let config
  try {
    config = JSON.parse(raw)
  } catch {
    throw new Error('Invalid JSON in .vide/config.json')
  }
  const object = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v)
  if (!object(config) || (config.scripts !== undefined && !object(config.scripts)))
    throw new Error('Expected an object for scripts in .vide/config.json')
  const command = config.scripts?.[phase]
  if (command === undefined) return
  if (
    typeof command !== 'string' ||
    !command.trim() ||
    command.length > 8000 ||
    /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(command.replace(/\r\n/g, '\n'))
  ) {
    throw new Error(`Invalid scripts.${phase} in .vide/config.json. Use a command up to 8,000 characters.`)
  }
  return command
}

// Non-interactive shells only. Keep a bounded tail for the user's retry card.
// Never return command output in a model tool result or write it to chat history.
function execute(
  shell: string,
  command: string,
  cwd: string,
  root: string,
  signal: AbortSignal
): Promise<string | null> {
  signal.throwIfAborted()
  const name = basename(shell)
    .toLowerCase()
    .replace(/\.exe$/, '')
  const args = ['pwsh', 'powershell'].includes(name)
    ? ['-NoProfile', '-NonInteractive', '-Command', command]
    : name === 'cmd'
      ? ['/d', '/c', command]
      : ['-c', command]
  const windows = process.platform === 'win32'
  return new Promise((resolve) => {
    const child = spawn(shell, args, {
      cwd,
      detached: !windows,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, VIDE_ROOT_PATH: root, VIDE_WORKSPACE_PATH: cwd }
    })
    let output = ''
    const append = (chunk: string) => {
      output = (output + chunk).slice(-6000)
    }
    child.stdout.setEncoding('utf8').on('data', append)
    child.stderr.setEncoding('utf8').on('data', append)
    child.on('error', (err) => append(err.message))
    const stop = () => {
      if (!child.pid) return
      if (windows) {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on(
          'error',
          () => child.kill()
        )
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* already stopped */
        }
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      stop()
    }, 10 * 60_000)
    child.once('close', (code, reason) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', stop)
      const status = timedOut ? 'Timed out after 10 minutes' : reason || 'Exit code ' + code
      resolve(!timedOut && code === 0 ? null : status + '\n' + stripVTControlCharacters(output).trim())
    })
  })
}

// Authorize setup before creating a worktree. Only execute the exact command
// shown, and check Main's config again if the user retries in the same folder.
export async function prepareScript(
  phase: Phase,
  root: string,
  name: string,
  shell: string,
  clientId: string,
  chat?: ScriptChat
) {
  const key = JSON.stringify([root, phase])
  const title = `${phase === 'setup' ? 'Setup' : 'Teardown'} · ${basename(root)} / ${name}`
  const ask = (card: Omit<ChatApproval, 'id'>) =>
    chat ? chat.ask(card, chat.signal) : new Promise<boolean | string>((resolve) => show(clientId, card, resolve))
  async function authorize() {
    const command = await configured(root, phase)
    chat?.signal.throwIfAborted()
    const signature = JSON.stringify([shell, command])
    if (trusted.get(key) !== signature) {
      trusted.delete(key)
      if (!command) return
      const answer = await ask({
        title,
        script: 'approve',
        command,
        text: `From ${root}/.vide/config.json\nRuns in the worktree using ${shell} with your account's permissions. Only run code you trust.`
      })
      chat?.signal.throwIfAborted()
      if (answer !== 'run' && answer !== 'trust') throw new Error(`${phase} declined. Do not retry.`)
      if (answer === 'trust') trusted.set(key, signature)
    }
    return command
  }
  let command = await authorize()
  return async (cwd: string): Promise<void> => {
    chat?.signal.throwIfAborted()
    if (!command) return
    if (busy.has(cwd)) throw new Error('Another workspace script is in progress')
    busy.add(cwd)
    const controller = new AbortController()
    running.add(controller)
    const signal = chat ? AbortSignal.any([controller.signal, chat.signal]) : controller.signal
    try {
      while (command) {
        signal.throwIfAborted()
        const text = `Running ${phase} in ${basename(cwd)}…`
        chat?.progress(text)
        const close = chat
          ? undefined
          : show(clientId, { script: 'running', title, text, command }, () => controller.abort())
        const failure = await execute(shell, command, cwd, root, signal).finally(() => close?.())
        signal.throwIfAborted()
        if (!failure) {
          chat?.progress(`Finished ${phase} in ${basename(cwd)}`)
          return
        }
        const retry = await ask({ script: 'retry', title: title + ' failed', command, text: cwd + '\n' + failure })
        signal.throwIfAborted()
        if (retry !== 'retry') throw new Error(`${phase} failed. Workspace kept. Do not retry automatically.`)
        const latest = await configured(root, phase)
        if (latest !== command) command = await authorize()
        if (!command) throw new Error(`${phase} removed. Workspace kept.`)
      }
    } finally {
      running.delete(controller)
      busy.delete(cwd)
    }
  }
}
