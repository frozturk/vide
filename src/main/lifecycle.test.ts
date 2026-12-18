import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatApproval } from '../shared/chat'
import { registerClient, unregisterClient } from './clients'
import { cancelScripts, confirmDiscard, decideScript, prepareScript, type ScriptChat } from './lifecycle'
import { inUse, withWorkspace } from './services/workspaceAccess'

let root: string, cwd: string, config: string
const configure = (setup: string, teardown?: string) =>
  writeFileSync(config, JSON.stringify({ scripts: { setup, teardown } }))
const ask = vi.fn<ScriptChat['ask']>()
const controller = new AbortController()
const chat = { ask, signal: controller.signal, progress: vi.fn() }
const setup = (shell = '/bin/sh') => prepareScript('setup', root, 'feature', shell, 'desktop', chat)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'vide scripts-')))
  cwd = join(root, 'feature')
  mkdirSync(cwd)
  mkdirSync(join(root, '.vide'))
  config = join(root, '.vide', 'config.json')
  ask.mockReset()
  chat.progress.mockClear()
})
afterEach(() => {
  cancelScripts()
  unregisterClient('phone')
  rmSync(root, { force: true, recursive: true })
})

it('leaves unconfigured workspaces alone and rejects invalid commands before creating a checkout', async () => {
  await (
    await setup()
  )(cwd)
  writeFileSync(config, '{')
  await expect(setup()).rejects.toThrow('Invalid JSON')
  writeFileSync(config, '{"scripts":{"setup":["not a command"]}}')
  await expect(setup()).rejects.toThrow('Invalid scripts.setup')
  configure('echo example')
  ask.mockResolvedValue(false)
  await expect(setup()).rejects.toThrow('declined')
  expect(ask).toHaveBeenCalledTimes(1)
  expect(chat.progress).not.toHaveBeenCalled()
})

it('requires explicit trust and scopes it by project, phase, shell and exact command until quit', async () => {
  configure('echo hello', 'echo hello')
  ask.mockResolvedValueOnce('run').mockResolvedValueOnce('trust').mockResolvedValue(false)
  await setup()
  await setup()
  await setup()
  expect(ask).toHaveBeenCalledTimes(2)
  await expect(prepareScript('teardown', root, 'feature', '/bin/sh', 'desktop', chat)).rejects.toThrow('declined')
  mkdirSync(join(cwd, '.vide'))
  writeFileSync(join(cwd, '.vide/config.json'), readFileSync(config))
  await expect(prepareScript('setup', cwd, 'feature', '/bin/sh', 'desktop', chat)).rejects.toThrow('declined')
  await expect(setup('/other-shell')).rejects.toThrow('declined')
  ask.mockResolvedValueOnce('trust')
  await setup()
  configure('echo changed')
  await expect(setup()).rejects.toThrow('declined')
  ask.mockResolvedValueOnce('trust')
  await setup()
  cancelScripts()
  await expect(setup()).rejects.toThrow('declined')
})

it.runIf(process.platform !== 'win32')(
  'keeps failure output bounded and reapproves changed scripts before retrying in place',
  async () => {
    configure('printf "%07000d" 1; echo failure-detail >&2; exit 7')
    const fixed = 'printf "%s" "$VIDE_ROOT_PATH|$VIDE_WORKSPACE_PATH|$PWD" > result'
    ask
      .mockResolvedValueOnce('run')
      .mockImplementationOnce(async () => {
        configure(fixed)
        return 'retry'
      })
      .mockResolvedValueOnce('run')
    await (
      await setup()
    )(cwd)
    expect(ask.mock.calls[1][0]).toMatchObject({ script: 'retry', text: expect.stringContaining('failure-detail') })
    expect(ask.mock.calls[1][0].text.length).toBeLessThan(6500)
    expect(ask.mock.calls[2][0]).toMatchObject({ script: 'approve', command: fixed })
    expect(readFileSync(join(cwd, 'result'), 'utf8')).toBe([root, cwd, cwd].join('|'))
    expect(JSON.stringify(chat.progress.mock.calls)).not.toContain('failure-detail')
  }
)

it('releases the checkout if the requesting device leaves before the prompt is sent', async () => {
  const sink = vi.fn()
  registerClient('phone', sink)
  const pending = withWorkspace(cwd, async () => {
    await Promise.resolve()
    return confirmDiscard('phone', cwd)
  })
  cancelScripts('phone')
  unregisterClient('phone')
  await expect(pending).rejects.toThrow('Worktree kept')
  expect(sink).not.toHaveBeenCalled()
  expect(inUse(cwd)).toBe(false)
})

it('only lets the initiating manual client answer approvals and cancels on disconnect', async () => {
  const cards: ChatApproval[] = []
  registerClient('phone', (_, event: any) => {
    if (event.card) cards.push(event.card)
  })
  configure('echo example')
  const pending = prepareScript('setup', root, 'feature', '/bin/sh', 'phone')
  await vi.waitFor(() => expect(cards).toHaveLength(1))
  const id = cards[0].id
  expect(() => decideScript('another', id, 'run')).toThrow()
  expect(() => decideScript('phone', id, true)).toThrow()
  cancelScripts('phone')
  await expect(pending).rejects.toThrow('declined')
  expect(() => decideScript('phone', id, 'run')).toThrow()
})

it.runIf(process.platform !== 'win32')('stops a running script when its chat turn is stopped', async () => {
  configure('touch started; sleep 20; touch finished')
  const stop = new AbortController()
  ask.mockResolvedValue('run')
  const run = await prepareScript('setup', root, 'feature', '/bin/sh', 'desktop', { ...chat, signal: stop.signal })
  const task = run(cwd)
  await vi.waitFor(() => expect(existsSync(join(cwd, 'started'))).toBe(true))
  stop.abort()
  await expect(task).rejects.toThrow()
  expect(existsSync(join(cwd, 'finished'))).toBe(false)
})
