import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  checkoutStatus,
  createWorktree,
  getDiff,
  gitSummary,
  listBranches,
  listWorktreeBranches,
  originRepository,
  orphanWorktrees,
  removeWorktree,
  statusHash,
  worktreeStatus
} from './git'

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

describe('workspace worktrees', () => {
  it('keeps submodule patches separate from text with diff.submodule=log', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-submodule-'))
    try {
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      git(root, 'config', 'diff.submodule', 'log')
      git(root, 'commit', '--allow-empty', '-m', 'base')
      const ref = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
      writeFileSync(join(root, 'README.md'), 'docs\n')
      git(root, 'add', 'README.md')
      git(root, 'update-index', '--add', '--cacheinfo', '160000', ref, 'tools')
      git(root, 'commit', '-m', 'add submodule')
      expect(await getDiff(root, 'HEAD')).toMatchObject({
        kind: 'ok',
        files: [
          { path: 'README.md', hunks: expect.not.stringContaining('Submodule tools') },
          { path: 'tools', hunks: expect.stringContaining('Subproject commit ' + ref) }
        ]
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('keeps quoted binary paths, renames and unrelated text patches', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-quoted-'))
    try {
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      const binary = 'Photo "Jan".png'
      const renamed = 'new "name".txt'
      writeFileSync(join(root, binary), Buffer.from([0, 1]))
      writeFileSync(join(root, 'normal.txt'), 'before\n')
      writeFileSync(join(root, 'old.txt'), 'keep\n')
      git(root, 'add', '.')
      git(root, 'commit', '-m', 'base')
      git(root, 'mv', 'old.txt', renamed)
      writeFileSync(join(root, binary), Buffer.from([0, 2]))
      writeFileSync(join(root, 'normal.txt'), 'after\n')
      const files = expect.arrayContaining([
        expect.objectContaining({ path: binary, status: 'modified' }),
        expect.objectContaining({ path: renamed, status: 'renamed' }),
        expect.objectContaining({ path: 'normal.txt', hunks: expect.stringContaining('+after') })
      ])
      expect(await getDiff(root)).toMatchObject({ kind: 'ok', files })
      git(root, 'commit', '-am', 'change')
      expect(await getDiff(root, 'HEAD')).toMatchObject({ kind: 'ok', files })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps unavailable worktrees registered during discovery and creation', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'vide-offline-')))
    try {
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      git(root, 'commit', '--allow-empty', '-m', 'base')
      const task = await createWorktree(root, 'workspace', 'task')
      const other = join(root, 'external')
      git(root, 'worktree', 'add', '-b', 'unrelated', other)
      renameSync(task.path, task.path + '-away')
      renameSync(other, other + '-away')
      expect(await orphanWorktrees(root, [])).toEqual([])
      const next = await createWorktree(root, 'workspace', 'task')
      expect(next.path).not.toBe(task.path)
      for (const path of [task.path, other]) {
        renameSync(path + '-away', path)
        git(path, 'rev-parse', '--show-toplevel')
      }
      expect(await orphanWorktrees(root, [next.path])).toEqual([{ path: task.path, branch: task.branch }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each(['diff.noprefix', 'diff.mnemonicPrefix'])('keeps tracked patches with %s enabled', async (setting) => {
    const root = mkdtempSync(join(tmpdir(), 'vide-prefix-'))
    try {
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      git(root, 'config', setting, 'true')
      const path = 'file with spaces.txt'
      writeFileSync(join(root, path), 'original\n')
      git(root, 'add', path)
      git(root, 'commit', '-m', 'initial')
      writeFileSync(join(root, path), 'edited\n')
      expect(await getDiff(root)).toMatchObject({
        kind: 'ok',
        files: [{ path, hunks: expect.stringContaining('+edited') }]
      })
      expect(await getDiff(root, 'HEAD')).toMatchObject({
        kind: 'ok',
        files: [{ path, hunks: expect.stringContaining('+original') }]
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('uses the committed checkout without copying ignored or untracked files from Main', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-checkout-'))
    try {
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      writeFileSync(join(root, '.gitignore'), '.env\n')
      writeFileSync(join(root, '.env.example'), 'committed')
      git(root, 'add', '-f', '.gitignore', '.env.example')
      git(root, 'commit', '-m', 'base')
      mkdirSync(join(root, 'app'))
      writeFileSync(join(root, '.env.example'), 'modified')
      writeFileSync(join(root, '.env'), 'ignored')
      writeFileSync(join(root, 'app', '.env.local'), 'local')
      const { path } = await createWorktree(root, 'workspace', 'clean')
      expect(readFileSync(join(path, '.env.example'), 'utf8')).toBe('committed')
      expect(existsSync(join(path, '.env'))).toBe(false)
      expect(existsSync(join(path, 'app', '.env.local'))).toBe(false)
      expect(readFileSync(join(root, '.env'), 'utf8')).toBe('ignored')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('only shares repository identity for supported origin URLs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-origin-'))
    try {
      git(root, 'init')
      expect(await originRepository(root)).toBeNull()
      for (const remote of [
        'git@host.test:org/repo.git',
        'https://user:example@host.test/org/repo.git?x=private',
        'ssh://git@host.test/org/repo'
      ]) {
        git(root, 'config', 'remote.origin.url', remote)
        expect(await originRepository(root)).toBe('host.test/org/repo')
      }
      git(root, 'config', 'remote.origin.url', '/tmp/local/repo')
      expect(await originRepository(root)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('distinguishes unavailable, detached, dirty and diverged checkouts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-status-'))
    try {
      expect(await checkoutStatus(root)).toBeNull()
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      expect(await checkoutStatus(root)).toMatchObject({
        branch: 'main',
        head: null,
        dirty: false,
        ahead: null,
        behind: null
      })
      git(root, 'commit', '--allow-empty', '-m', 'base')
      git(root, 'branch', 'base')
      git(root, 'branch', '--set-upstream-to=base')
      git(root, 'commit', '--allow-empty', '-m', 'local')
      expect(await gitSummary(root)).toMatchObject({ ahead: 1, behind: 0, dirty: false })
      git(root, 'checkout', 'base')
      git(root, 'commit', '--allow-empty', '-m', 'remote')
      git(root, 'checkout', 'main')
      writeFileSync(join(root, 'new'), 'staged')
      git(root, 'add', 'new')
      writeFileSync(join(root, 'new'), 'changed')
      writeFileSync(join(root, 'other'), 'untracked')
      expect(await checkoutStatus(root)).toMatchObject({
        branch: 'main',
        upstream: 'base',
        head: expect.stringMatching(/^[a-f0-9]+$/),
        ahead: 1,
        behind: 1,
        dirty: true,
        modified: 1,
        staged: 1,
        untracked: 1
      })
      git(root, 'checkout', '--detach')
      expect(await checkoutStatus(root)).toMatchObject({ branch: null, upstream: null, ahead: null, behind: null })
      expect((await gitSummary(root)).branch).toBe('HEAD')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('never reports the parent repository for a folder without its own checkout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-parent-'))
    try {
      git(root, 'init', '-b', 'main')
      const nested = join(root, 'nested')
      mkdirSync(join(nested, '.git'), { recursive: true })
      expect(await checkoutStatus(nested)).toBeNull()
      expect(await statusHash(nested)).toBe('no-repo')
      rmSync(join(nested, '.git'), { recursive: true })
      expect(await checkoutStatus(nested)).toBeNull()
      writeFileSync(join(nested, '.git'), 'gitdir: ' + join(root, 'missing'))
      expect(await checkoutStatus(nested)).toBeNull()
      expect(await statusHash(nested)).toBe('no-repo')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('lists untracked files inside new folders', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-untracked-test-'))
    try {
      git(root, 'init', '-b', 'main')
      mkdirSync(join(root, 'feature', 'nested'), { recursive: true })
      writeFileSync(join(root, 'feature', 'nested', 'file.ts'), 'export const x = 1\n')
      const diff = await getDiff(root)
      if (diff.kind !== 'ok') throw new Error(diff.kind)
      expect(diff.files.map((f) => [f.path, f.status])).toEqual([['feature/nested/file.ts', 'untracked']])
      expect(diff.files[0].hunks).toContain('+export const x = 1')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('lists branches by commit date and rejects a missing base without creating a worktree', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-branches-test-'))
    try {
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      for (const [branch, date] of [
        ['main', '2024-01-01'],
        ['z-recent', '2024-03-01'],
        ['a-older', '2024-02-01']
      ]) {
        if (branch !== 'main') git(root, 'checkout', '-b', branch, 'main')
        execFileSync('git', ['commit', '--allow-empty', '-m', branch], {
          cwd: root,
          stdio: 'ignore',
          env: { ...process.env, GIT_AUTHOR_DATE: `${date}T12:00:00Z`, GIT_COMMITTER_DATE: `${date}T12:00:00Z` }
        })
      }
      expect(await listBranches(root)).toEqual(['z-recent', 'a-older', 'main'])
      git(root, 'update-ref', 'refs/remotes/origin/recent', 'z-recent')
      git(root, 'update-ref', 'refs/remotes/origin/main', 'main')
      git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
      git(root, 'update-ref', 'refs/remotes/upstream/other', 'z-recent')
      git(root, 'branch', 'origin/recent', 'main')
      const branches = await listWorktreeBranches(root)
      expect(branches.map((branch) => branch.ref)).toEqual([
        'refs/heads/z-recent',
        'refs/remotes/origin/recent',
        'refs/heads/a-older',
        'refs/heads/main',
        'refs/heads/origin/recent',
        'refs/remotes/origin/main'
      ])
      expect(branches.find((branch) => branch.ref === 'refs/remotes/origin/recent')?.name).toBe('origin/recent')
      const remote = await createWorktree(root, 'workspace', 'from-origin', 'refs/remotes/origin/recent')
      const local = await createWorktree(root, 'workspace', 'from-local', 'refs/heads/origin/recent')
      expect(remote.baseSha).toBe(
        execFileSync('git', ['rev-parse', 'z-recent'], { cwd: root, encoding: 'utf8' }).trim()
      )
      expect(local.baseSha).toBe(execFileSync('git', ['rev-parse', 'main'], { cwd: root, encoding: 'utf8' }).trim())
      expect(remote.baseSha).not.toBe(local.baseSha)
      expect(await worktreeStatus(remote.path, remote.baseSha, remote.branch)).toEqual({
        dirty: false,
        hasOwnCommits: false
      })
      const beforeBranches = await listBranches(root)
      const before = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' })
      await expect(createWorktree(root, 'workspace', 'missing-base', 'deleted-branch')).rejects.toThrow(
        'Base branch no longer exists: deleted-branch'
      )
      expect(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' })).toBe(before)
      expect(await listBranches(root)).toEqual(beforeBranches)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('creates unique workspaces and reports dirty and committed work', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vide-workspace-test-'))
    git(root, 'init')
    git(root, 'config', 'user.email', 'vide@example.test')
    git(root, 'config', 'user.name', 'Vide Test')
    writeFileSync(join(root, 'README.md'), 'initial\n')
    git(root, 'add', 'README.md')
    git(root, 'commit', '-m', 'initial')

    const first = await createWorktree(root, 'workspace', 'auth feature')
    const second = await createWorktree(root, 'workspace', 'auth feature')
    expect(first.name).toBe('auth-feature')
    expect(second.name).toBe('auth-feature-2')
    expect(await checkoutStatus(first.path)).toMatchObject({ branch: first.branch, dirty: false })
    expect(await checkoutStatus(second.path)).toMatchObject({ branch: second.branch, dirty: false })
    expect(await worktreeStatus(first.path, first.baseSha, first.branch)).toEqual({
      dirty: false,
      hasOwnCommits: false
    })

    git(first.path, 'config', 'status.showUntrackedFiles', 'no')
    writeFileSync(join(first.path, '.env.local'), 'private')
    writeFileSync(join(root, '.git/info/exclude'), '.env.local\n')
    expect((await worktreeStatus(first.path, first.baseSha, first.branch)).dirty).toBe(true)
    rmSync(join(first.path, '.env.local'))
    git(first.path, 'config', '--unset', 'status.showUntrackedFiles')
    writeFileSync(join(first.path, 'README.md'), 'changed\n')
    expect((await worktreeStatus(first.path, first.baseSha, first.branch)).dirty).toBe(true)
    git(first.path, 'add', 'README.md')
    git(first.path, 'commit', '-m', 'change')
    expect(await worktreeStatus(first.path, first.baseSha, first.branch)).toEqual({ dirty: false, hasOwnCommits: true })

    const removed = await removeWorktree({ path: first.path, branch: first.branch, force: false, deleteBranch: false })
    expect(removed.branchKept).toBe(true)
    expect(() =>
      execFileSync('git', ['show-ref', '--verify', `refs/heads/${first.branch}`], { cwd: root, stdio: 'ignore' })
    ).not.toThrow()

    await removeWorktree({ path: second.path, branch: second.branch, force: false, deleteBranch: true })
    expect(() =>
      execFileSync('git', ['show-ref', '--verify', `refs/heads/${second.branch}`], { cwd: root, stdio: 'ignore' })
    ).toThrow()
  })
  it('lists unmanaged vide worktrees even after their branch is renamed', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'vide-orphan-test-')))
    try {
      git(root, 'init', '-b', 'main')
      git(root, 'config', 'user.email', 'vide@example.test')
      git(root, 'config', 'user.name', 'Vide Test')
      git(root, 'commit', '--allow-empty', '-m', 'initial')
      const live = await createWorktree(root, 'workspace', 'live')
      const renamed = await createWorktree(root, 'workspace', 'renamed')
      const detached = await createWorktree(root, 'workspace', 'detached')
      git(renamed.path, 'branch', '-m', 'someone/feature')
      git(detached.path, 'checkout', '--detach')
      expect(await orphanWorktrees(root, [live.path])).toEqual([
        { path: detached.path, branch: '' },
        { path: renamed.path, branch: 'someone/feature' }
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

it('reviews only the worker changes when the selected base differs from Main', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vide-chat-base-'))
  try {
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.email', 'vide@example.test')
    git(root, 'config', 'user.name', 'Vide Test')
    git(root, 'commit', '--allow-empty', '-m', 'start')
    git(root, 'checkout', '-b', 'release')
    writeFileSync(join(root, 'release.txt'), 'existing work')
    git(root, 'add', 'release.txt')
    git(root, 'commit', '-m', 'release')
    git(root, 'checkout', 'main')
    const wt = await createWorktree(root, 'codex', 'change', 'release')
    writeFileSync(join(wt.path, 'worker.txt'), 'new work')
    git(wt.path, 'add', 'worker.txt')
    git(wt.path, 'commit', '-m', 'worker')
    const diff = await getDiff(wt.path, undefined, false, true, wt.baseSha)
    expect(diff).toMatchObject({
      kind: 'ok',
      basis: 'starting-commit',
      base: wt.baseSha,
      files: [{ path: 'worker.txt' }]
    })
    for (const missing of [undefined, 'a'.repeat(40)]) {
      expect(await getDiff(wt.path, undefined, false, true, missing)).toMatchObject({
        kind: 'ok',
        basis: 'merge-base',
        files: [{ path: 'release.txt' }, { path: 'worker.txt' }]
      })
    }
    expect(await getDiff(wt.path)).toMatchObject({ basis: 'head', files: [] })
    expect(await getDiff(root, undefined, false, true)).toMatchObject({ basis: 'working-tree-only' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('invalidates live diffs after same-size tracked edits and clean commits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vide-diff-hash-'))
  try {
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.email', 'vide@example.test')
    git(root, 'config', 'user.name', 'Vide Test')
    const file = join(root, 'tracked file')
    writeFileSync(file, 'foo\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'base')
    const base = await statusHash(root)
    writeFileSync(file, 'bar\n')
    const first = await statusHash(root)
    expect(await statusHash(root)).toBe(first)
    writeFileSync(file, 'baz\n')
    expect(await statusHash(root)).not.toBe(first)
    git(root, 'commit', '-am', 'change')
    expect(await statusHash(root)).not.toBe(base)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
