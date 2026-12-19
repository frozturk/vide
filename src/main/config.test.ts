import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configPath, reloadConfig, saveConfig } from './config'

const mock = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => mock.userData } }))

beforeEach(() => {
  mock.userData = mkdtempSync(join(tmpdir(), 'vide-config-'))
})
afterEach(() => rmSync(mock.userData, { recursive: true, force: true }))

it('loads only known preferences without editing the saved file', () => {
  const saved = { agentKinds: [], relayUrl: 'https://relay.example', shell: '/bin/bash', custom: true }
  writeFileSync(configPath(), JSON.stringify(saved))
  expect(reloadConfig()).not.toHaveProperty('custom')
  expect(JSON.parse(readFileSync(configPath(), 'utf8'))).toEqual(saved)
})

it('preserves direct edits, invalid reloads and external removals while Settings is open', () => {
  const initial = reloadConfig()
  for (const raw of ['{"agentKinds":[]}', '{']) {
    writeFileSync(configPath(), raw)
    if (raw === '{') expect(() => reloadConfig()).toThrow('Fix the configuration')
    expect(() => saveConfig(initial)).toThrow('changed on disk')
    expect(readFileSync(configPath(), 'utf8')).toBe(raw)
  }
  rmSync(configPath())
  expect(() => saveConfig(initial)).toThrow('changed on disk')
  writeFileSync(configPath(), '{"agentKinds":[]}')
  saveConfig({ ...reloadConfig(), shell: 'updated' })
  expect(reloadConfig().shell).toBe('updated')
})

it.skipIf(process.platform === 'win32')('updates the linked configuration while keeping the symlink', () => {
  const target = join(mock.userData, 'managed.json')
  writeFileSync(target, '{"agentKinds":[]}')
  symlinkSync('managed.json', configPath())
  saveConfig({ ...reloadConfig(), shell: 'updated' })
  expect(lstatSync(configPath()).isSymbolicLink()).toBe(true)
  expect(JSON.parse(readFileSync(target, 'utf8')).shell).toBe('updated')
  rmSync(target)
  expect(() => reloadConfig()).toThrow()
  expect(lstatSync(configPath()).isSymbolicLink()).toBe(true)
})

describe('Codex terminal isolation', () => {
  it('persists an isolated launch command for new installations', () => {
    const config = reloadConfig()
    expect(config.agentKinds.find((kind) => kind.id === 'codex')?.command).toBe('codex --no-daemon')
    expect(JSON.parse(readFileSync(configPath(), 'utf8'))).toEqual(config)
  })

  it('preserves custom commands and other agent kinds', () => {
    const kinds = [
      { id: 'codex', name: 'Custom', command: 'my-codex --profile work', color: '#ffffff' },
      { id: 'custom', name: 'Other', command: 'codex', color: '#ffffff' }
    ]
    writeFileSync(configPath(), JSON.stringify({ agentKinds: kinds }))
    expect(reloadConfig().agentKinds.slice(0, 2)).toEqual(kinds)
  })
})

it('seeds once and persists removed, renamed and empty provider lists', () => {
  const first = reloadConfig()
  const renamed = { ...first.agentKinds[0], id: 'new' }
  saveConfig({ agentKinds: [renamed] })
  expect(reloadConfig().agentKinds).toEqual([renamed])
  saveConfig({ agentKinds: [] })
  expect(reloadConfig().agentKinds).toEqual([])
})

it('preserves invalid files and rejects empty and duplicate IDs', () => {
  const {
    agentKinds: [kind]
  } = reloadConfig()
  expect(() => saveConfig({ agentKinds: [kind, { ...kind, id: ' ' + kind.id }] })).toThrow('unique')
  expect(() => saveConfig({ agentKinds: [{ ...kind, id: ' ' }] })).toThrow('provider ID')
  for (const raw of ['{', '{"agentKinds":false}', JSON.stringify({ agentKinds: [kind, kind] })]) {
    writeFileSync(configPath(), raw)
    expect(() => reloadConfig()).toThrow('Fix the configuration')
    expect(readFileSync(configPath(), 'utf8')).toBe(raw)
  }
})
