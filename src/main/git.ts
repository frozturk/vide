import { appendFile, lstat, mkdir, readFile, stat } from 'fs/promises'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { basename, dirname, join, resolve, sep } from 'path'
import { promisify } from 'util'
import type {
  DiffFile,
  DiffResult,
  GitCommit,
  GitSummary,
  OrphanWorktree,
  WorktreeBranch,
  WorktreeStatus
} from '../shared/types'

const exec = promisify(execFile)
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const MAX_UNTRACKED = 200
const MAX_FILE_SIZE = 1024 * 1024
const MAX_COMMITS = 10
const CONTEXT = 3
const FULL_CONTEXT = 100000
// The patch parser needs stable headers even with diff.noprefix or diff.mnemonicPrefix.
const patchOptions = [
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--submodule=short',
  '--no-color',
  '--find-renames',
  '--no-ext-diff'
]

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

export async function repoRoot(cwd: string): Promise<string | null> {
  try {
    return resolve((await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, ''))
  } catch {
    return null
  }
}

// Folder selection can walk up to a parent repository. Workspace reads must
// stay at the selected checkout, including when a nested .git file is lost.
async function checkoutRoot(cwd: string): Promise<string | null> {
  const out = await git(cwd, ['rev-parse', '--show-prefix', '--show-toplevel']).catch(() => null)
  if (!out?.startsWith('\n')) return null
  return resolve(out.slice(1).replace(/\r?\n$/, ''))
}

async function hasCheckout(cwd: string): Promise<boolean> {
  const marker = join(cwd, '.git')
  const info = await stat(marker).catch(() => null)
  if (!info?.isDirectory()) return !!info
  return lstat(join(marker, 'HEAD')).then(
    () => true,
    () => false
  )
}

export async function mainRepoRoot(cwd: string): Promise<string> {
  const dirs = await git(cwd, [
    'rev-parse',
    '--path-format=absolute',
    '--git-dir',
    '--git-common-dir',
    '--show-toplevel'
  ])
  const paths = dirs.replace(/\r?\n$/, '').split(/\r?\n/)
  if (paths.length !== 3 || paths.some((path) => !path)) throw new Error('Could not identify the Git checkout')
  const [dir, common, checkout] = paths
  if (dir === common) return resolve(checkout)
  if (basename(common) === '.git') return dirname(resolve(common))

  // Submodules can set core.worktree. With --separate-git-dir, Git may
  // only know the metadata location. Verify the enclosing project in that case.
  const candidate = (await repoRoot(common)) ?? (await repoRoot(dirname(checkout)))
  if (candidate && (await git(candidate, ['rev-parse', '--absolute-git-dir'])).trimEnd() === common) return candidate
  throw new Error('Could not identify the main Git checkout')
}

export async function projectRootOf(cwd: string): Promise<string> {
  try {
    return await mainRepoRoot(cwd)
  } catch {
    return cwd
  }
}

async function headSha(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ['rev-parse', '--verify', 'HEAD'])).trim()
  } catch {
    return null
  }
}

export async function listBranches(cwd: string): Promise<string[]> {
  try {
    const out = await git(cwd, ['branch', '--format=%(refname:short)', '--sort=-committerdate'])
    return out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

export async function checkoutBranch(cwd: string, branch: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await git(cwd, ['checkout', branch])
    return { ok: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: msg.replace(/^Command failed: git \S+ /, '').trim() }
  }
}

export async function listWorktreeBranches(cwd: string): Promise<WorktreeBranch[]> {
  const out = await git(cwd, [
    'for-each-ref',
    '--format=%(refname)%00%(symref)',
    '--sort=refname',
    '--sort=-committerdate',
    'refs/heads/',
    'refs/remotes/origin/'
  ])
  return out.split('\n').flatMap((line) => {
    const [ref, symbolicTarget] = line.split('\0')
    if (!ref || symbolicTarget || ref === 'refs/remotes/origin/HEAD') return []
    return [
      { ref, name: ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref.slice('refs/remotes/'.length) }
    ]
  })
}

export async function createWorktree(
  agentCwd: string,
  kindId: string,
  customName?: string,
  baseBranch?: string,
  reserved: (path: string) => boolean = () => false
): Promise<{ path: string; branch: string; baseSha: string; name: string }> {
  const root = await mainRepoRoot(agentCwd)
  // Pickers send full refs to distinguish local origin/foo from remote origin/foo.
  const baseRef =
    baseBranch?.startsWith('refs/heads/') || baseBranch?.startsWith('refs/remotes/origin/')
      ? baseBranch
      : `refs/heads/${baseBranch}`
  const sha = baseBranch
    ? await git(root, ['show-ref', '--verify', '--hash', baseRef])
        .then((out) => out.trim())
        .catch(() => {
          throw new Error(`Base branch no longer exists: ${baseBranch}`)
        })
    : await headSha(agentCwd)
  if (!sha) throw new Error('repository has no commits')
  const now = new Date()
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('')
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('')
  const suffix = `${kindId}-${stamp}-${time}`
  const requested = customName
    ? customName
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
    : suffix
  if (!requested) throw new Error('Workspace name must contain a letter or number')
  await ensureGitignore(root, '.vide/worktrees/')
  const registered = new Set((await listWorktrees(root)).map((w) => w.path))
  let slug = requested
  let branch = ''
  let path = ''
  let created = false
  for (let n = 1; n <= 100; n++) {
    slug = n === 1 ? requested : `${requested}-${n}`
    branch = `vide/${slug}`
    path = join(root, '.vide', 'worktrees', slug)
    if (registered.has(path) || reserved(path)) continue
    await mkdir(dirname(path), { recursive: true })
    try {
      await git(root, ['worktree', 'add', '-b', branch, path, sha])
      created = true
      break
    } catch (err) {
      const exists = await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
        .then(() => true)
        .catch(() => false)
      if (!exists) throw err
    }
  }
  if (!created) throw new Error(`Could not find an available workspace name for ${requested}`)
  return { path, branch, baseSha: sha, name: slug }
}

// Git can silently remove ignored files even without --force. Include them
// and override any local status.showUntrackedFiles setting for this decision.
export async function hasLocalFiles(path: string): Promise<boolean> {
  const status = await git(path, [
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '--untracked-files=normal',
    '--ignored=matching',
    '--ignore-submodules=none'
  ])
  return status.length > 0
}

export async function worktreeStatus(path: string, baseSha?: string, branch?: string): Promise<WorktreeStatus> {
  const dirty = await hasLocalFiles(path)
  if (!branch) return { dirty, hasOwnCommits: false }
  const tip = await git(path, ['rev-parse', '--verify', `refs/heads/${branch}`])
  return { dirty, hasOwnCommits: tip.trim() !== baseSha }
}

export async function requireUnlockedWorktree(path: string): Promise<void> {
  const gitDir = (await git(path, ['rev-parse', '--absolute-git-dir'])).trim()
  const lock = await lstat(join(gitDir, 'locked')).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (lock) throw new Error('Git has locked this worktree. Unlock it before deleting the workspace.')
}

export async function removeWorktree(opts: {
  path: string
  branch?: string
  cleanupBase?: string
  force: boolean
  deleteBranch: boolean
}): Promise<{ branchKept: boolean }> {
  const root = await mainRepoRoot(opts.path)
  if (!root || resolve(opts.path) === resolve(root)) throw new Error('Expected an isolated worktree')
  const args = ['worktree', 'remove']
  if (opts.force) args.push('--force')
  args.push(opts.path)
  await git(root, args)
  if (opts.branch && (opts.deleteBranch || opts.cleanupBase)) {
    try {
      // HEAD may be detached or on a different branch. Only the checkbox
      // authorizes deleting a branch that has moved beyond its starting point.
      if (!opts.deleteBranch) {
        const tip = await git(root, ['rev-parse', '--verify', `refs/heads/${opts.branch}`])
        if (tip.trim() !== opts.cleanupBase) return { branchKept: true }
      }
      await git(root, ['branch', '-D', '--', opts.branch])
      return { branchKept: false }
    } catch {
      return { branchKept: true }
    }
  }
  return { branchKept: !!opts.branch }
}

// Only share a repository identifier. The raw remote may contain credentials,
// query parameters or local filesystem paths.
export async function originRepository(cwd: string): Promise<string | null> {
  try {
    const remote = (await git(cwd, ['remote', 'get-url', 'origin'])).trim()
    const scp = remote.match(/^(?:[\w.-]+@)?([\w.-]+):([\w.-]+\/[\w./-]+)$/)
    const url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : remote)
    if (!['ssh:', 'http:', 'https:', 'git:'].includes(url.protocol)) return null
    const path = url.pathname.replace(/\/$/, '').replace(/\.git$/, '')
    if (!/^\/[\w.-]+(?:\/[\w.-]+)+$/.test(path)) return null
    return url.host + path
  } catch {
    return null
  }
}

// An unavailable checkout may be on an unmounted volume. Keep its registration
// intact and reserve its name without offering it as an orphan.
async function listWorktrees(root: string) {
  const out = await git(root, ['worktree', 'list', '--porcelain', '-z'])
  return out
    .split('\0\0')
    .filter(Boolean)
    .map((block) => {
      const [entry, ...fields] = block.split('\0')
      if (!entry.startsWith('worktree ')) throw new Error('Invalid Git worktree listing')
      const prefix = 'branch refs/heads/'
      return {
        path: resolve(entry.slice('worktree '.length)),
        branch: fields.find((s) => s.startsWith(prefix))?.slice(prefix.length) ?? '',
        prunable: fields.some((s) => s === 'prunable' || s.startsWith('prunable '))
      }
    })
}

export async function orphanWorktrees(cwd: string, livePaths: string[]): Promise<OrphanWorktree[]> {
  const root = await mainRepoRoot(cwd).catch(() => null)
  if (!root) return []
  const videDir = join(root, '.vide', 'worktrees') + sep
  const live = new Set(livePaths.map((path) => resolve(path)))
  const result: OrphanWorktree[] = []
  for (const { path, branch, prunable } of await listWorktrees(root)) {
    if (prunable || path === resolve(root) || live.has(path)) continue
    if (path.startsWith(videDir) || branch.startsWith('vide/')) result.push({ path, branch })
  }
  return result
}

export async function statusHash(cwd: string): Promise<string> {
  if (!(await hasCheckout(cwd))) return 'no-repo'
  const out = await git(cwd, [
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '--branch',
    '--untracked-files=all',
    '-z'
  ]).catch(() => null)
  if (out === null) return 'no-repo'
  // Porcelain includes HEAD and staged object IDs, but unstaged edits can
  // have identical flags and line counts. Include the changed files' metadata.
  const hash = createHash('sha1').update(out)
  const { statusByPath, untracked } = parseStatus(out)
  const paths = [...statusByPath.keys(), ...untracked.slice(0, MAX_UNTRACKED)]
  for (let i = 0; i < paths.length; i += 32) {
    const signatures = await Promise.all(
      paths.slice(i, i + 32).map(async (path) => {
        try {
          const info = await lstat(join(cwd, path), { bigint: true })
          return `${info.mtimeNs}:${info.ctimeNs}:${info.size}`
        } catch {
          return 'gone'
        }
      })
    )
    hash.update(signatures.join(';') + ';')
  }
  return hash.digest('hex')
}

const inflight = new Map<string, Promise<DiffResult>>()

export function getDiff(
  cwd: string,
  ref?: string,
  full = false,
  allChanges = false,
  baseSha?: string
): Promise<DiffResult> {
  const key = `${cwd}\0${ref ?? ''}\0${full ? 'full' : ''}\0${allChanges ? 'all' : ''}\0${baseSha ?? ''}`
  const existing = inflight.get(key)
  if (existing) return existing
  const context = full ? FULL_CONTEXT : CONTEXT
  const p = (ref ? computeCommitDiff(cwd, ref, context) : computeDiff(cwd, context, allChanges, baseSha)).finally(() =>
    inflight.delete(key)
  )
  inflight.set(key, p)
  return p
}

export async function gitLog(cwd: string, skip = 0): Promise<GitCommit[]> {
  const root = await checkoutRoot(cwd)
  if (!root) return []
  try {
    const out = await git(root, [
      'log',
      `--max-count=${MAX_COMMITS}`,
      `--skip=${skip}`,
      '--no-color',
      '--format=%H%x00%h%x00%an%x00%ar%x00%s'
    ])
    const commits: GitCommit[] = []
    for (const line of out.split('\n')) {
      if (!line) continue
      const [sha, short, author, date, subject] = line.split('\0')
      commits.push({ sha, short, author, date, subject })
    }
    return commits
  } catch {
    return []
  }
}

async function computeCommitDiff(cwd: string, sha: string, context: number): Promise<DiffResult> {
  const root = await checkoutRoot(cwd)
  if (!root) return { kind: 'no-repo' }
  let base = EMPTY_TREE
  try {
    base = (await git(root, ['rev-parse', '--verify', `${sha}^`])).trim()
  } catch {
    base = EMPTY_TREE
  }
  const nameStatus = await git(root, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--name-status',
    '--find-renames',
    base,
    sha
  ])
  const statusByPath = parseNameStatus(nameStatus)
  const diffOut = await git(root, [
    '-c',
    'core.quotePath=false',
    'diff',
    base,
    sha,
    `--unified=${context}`,
    ...patchOptions
  ])
  const files: DiffFile[] = splitDiff(diffOut).map((chunk) => ({
    path: chunk.path,
    status: statusByPath.get(chunk.path) ?? 'modified',
    hunks: chunk.text
  }))
  return { kind: 'ok', basis: 'commit', base, files, truncated: 0 }
}

function parseNameStatus(out: string): Map<string, DiffFile['status']> {
  const map = new Map<string, DiffFile['status']>()
  for (const line of out.split('\n')) {
    if (!line) continue
    const parts = line.split('\t')
    const code = parts[0][0]
    const path = gitPath(parts[parts.length - 1])
    if (code === 'A') map.set(path, 'added')
    else if (code === 'D') map.set(path, 'deleted')
    else if (code === 'R') map.set(path, 'renamed')
    else map.set(path, 'modified')
  }
  return map
}

async function forkPoint(root: string): Promise<string | null> {
  try {
    const main = await mainRepoRoot(root)
    if (resolve(main) === resolve(root)) return null
    const mainHead = (await git(main, ['rev-parse', '--verify', 'HEAD'])).trim()
    return (await git(root, ['merge-base', mainHead, 'HEAD'])).trim()
  } catch {
    return null
  }
}

async function computeDiff(cwd: string, context: number, allChanges: boolean, baseSha?: string): Promise<DiffResult> {
  const root = await checkoutRoot(cwd)
  if (!root) return { kind: 'no-repo' }
  const savedBase =
    allChanges && baseSha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseSha)
      ? await git(root, ['cat-file', '-e', baseSha + '^{commit}']).then(
          () => baseSha,
          () => null
        )
      : null
  const fork = allChanges ? (savedBase ?? (await forkPoint(root))) : null
  const basis = savedBase ? 'starting-commit' : fork ? 'merge-base' : allChanges ? 'working-tree-only' : 'head'
  const base = fork ?? ((await headSha(root)) ? 'HEAD' : EMPTY_TREE)
  const statusOut = await git(root, [
    '-c',
    'core.quotePath=false',
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '--untracked-files=all',
    '-z'
  ])
  const { statusByPath, untracked } = parseStatus(statusOut)
  const statuses = fork
    ? parseNameStatus(await git(root, ['-c', 'core.quotePath=false', 'diff', '--name-status', '--find-renames', base]))
    : statusByPath
  const diffOut = await git(root, ['-c', 'core.quotePath=false', 'diff', base, `--unified=${context}`, ...patchOptions])
  const files: DiffFile[] = splitDiff(diffOut).map((chunk) => ({
    path: chunk.path,
    status: statuses.get(chunk.path) ?? 'modified',
    hunks: chunk.text
  }))
  let truncated = 0
  for (const [i, path] of untracked.entries()) {
    if (i >= MAX_UNTRACKED) {
      truncated = untracked.length - MAX_UNTRACKED
      break
    }
    files.push(await untrackedDiff(root, path))
  }
  return { kind: 'ok', basis, base, files, truncated }
}

function parseStatus(out: string): {
  statusByPath: Map<string, DiffFile['status']>
  untracked: string[]
} {
  const statusByPath = new Map<string, DiffFile['status']>()
  const untracked: string[] = []
  const tokens = out.split('\0').filter(Boolean)
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.startsWith('1 ')) {
      const fields = t.split(' ')
      statusByPath.set(fields.slice(8).join(' '), xyToStatus(fields[1]))
    } else if (t.startsWith('2 ')) {
      const fields = t.split(' ')
      statusByPath.set(fields.slice(9).join(' '), 'renamed')
      i++
    } else if (t.startsWith('u ')) {
      const fields = t.split(' ')
      statusByPath.set(fields.slice(10).join(' '), 'modified')
    } else if (t.startsWith('? ')) {
      untracked.push(t.slice(2))
    }
  }
  return { statusByPath, untracked }
}

function xyToStatus(xy: string): DiffFile['status'] {
  if (xy.includes('A')) return 'added'
  if (xy.includes('D')) return 'deleted'
  return 'modified'
}

function gitPath(s: string): string {
  if (!s.startsWith('"') || !s.endsWith('"')) return s
  const escapes: Record<string, string> = {
    '\\': '\\',
    '"': '"',
    t: '\t',
    n: '\n',
    r: '\r',
    b: '\b',
    f: '\f',
    a: '\x07',
    v: '\v'
  }
  return s
    .slice(1, -1)
    .replace(/\\(\\|"|[tnrbfav]|[0-7]{3})/g, (_, esc: string) => escapes[esc] ?? String.fromCharCode(parseInt(esc, 8)))
}

function chunkPath(text: string): string | undefined {
  // Renames, binary changes and mode-only patches can omit both file markers.
  const renamed = text.match(/^(?:rename|copy) to (.+)$/m)
  if (renamed) return gitPath(renamed[1])
  const marker = text.match(/^\+\+\+ ("?b\/.+?)\t?$/m) ?? text.match(/^--- ("?a\/.+?)\t?$/m)
  if (marker) return gitPath(marker[1]).slice(2)
  // With renames handled above, the two names in the header are identical.
  const header = text.match(/^diff --git ("?)a\/(.+)\1 \1b\/\2\1$/m)
  if (header) return gitPath(header[1] + header[2] + header[1])
}

function splitDiff(out: string): { path: string; text: string }[] {
  const chunks: { path: string; text: string }[] = []
  const parts = out.split(/^(?=diff --git )/m)
  for (const text of parts) {
    if (!text) continue
    const path = chunkPath(text)
    if (!path) throw new Error('Could not read the file path in a Git patch')
    chunks.push({ path, text })
  }
  return chunks
}

async function untrackedDiff(root: string, path: string): Promise<DiffFile> {
  const placeholder: DiffFile = { path, status: 'untracked', hunks: '' }
  let info
  try {
    info = await stat(join(root, path))
  } catch {
    return placeholder
  }
  if (!info.isFile() || info.size > MAX_FILE_SIZE) return placeholder
  try {
    await exec(
      'git',
      ['-c', 'core.quotePath=false', 'diff', '--no-index', '--unified=3', '--no-color', '--', '/dev/null', path],
      { cwd: root, maxBuffer: 16 * 1024 * 1024 }
    )
    return placeholder
  } catch (err) {
    const e = err as { code?: number; stdout?: string }
    if (e.code === 1 && typeof e.stdout === 'string' && !/^Binary files /m.test(e.stdout)) {
      return { path, status: 'untracked', hunks: e.stdout }
    }
    return placeholder
  }
}

// A missing repository or failed status is unknown.
export async function checkoutStatus(cwd: string) {
  if (!(await hasCheckout(cwd))) return null
  const status = await git(cwd, [
    '--no-optional-locks',
    'status',
    '--porcelain=v2',
    '--branch',
    '--ahead-behind',
    '--untracked-files=normal'
  ]).catch(() => null)
  if (status === null) return null
  let branch: string | null = null
  let head: string | null = null
  let upstream: string | null = null
  let ahead: number | null = null
  let behind: number | null = null
  let modified = 0
  let staged = 0
  let untracked = 0
  for (const line of status.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      const name = line.slice('# branch.head '.length)
      branch = name === '(detached)' ? null : name
    } else if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length)
      head = oid === '(initial)' ? null : oid
    } else if (line.startsWith('# branch.upstream ')) {
      upstream = line.slice('# branch.upstream '.length)
    } else if (line.startsWith('# branch.ab ')) {
      const counts = line.match(/^# branch\.ab \+(\d+) -(\d+)$/)
      if (counts) {
        ahead = Number(counts[1])
        behind = Number(counts[2])
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      const xy = line.split(' ')[1] ?? ''
      if (xy[0] !== '.') staged++
      if (xy[1] !== '.') modified++
    } else if (line.startsWith('? ')) {
      untracked++
    }
  }
  return {
    branch,
    head,
    upstream,
    ahead,
    behind,
    dirty: modified + staged + untracked > 0,
    modified,
    staged,
    untracked
  }
}

export async function gitSummary(cwd: string): Promise<GitSummary> {
  const status = await checkoutStatus(cwd)
  return {
    branch: status?.branch ?? (status?.head ? 'HEAD' : null),
    dirty: status?.dirty ?? false,
    ahead: status?.ahead ?? 0,
    behind: status?.behind ?? 0,
    modified: status?.modified ?? 0,
    staged: status?.staged ?? 0,
    untracked: status?.untracked ?? 0
  }
}

async function ensureGitignore(root: string, entry: string): Promise<void> {
  const gitignore = join(root, '.gitignore')
  let content = ''
  try {
    content = await readFile(gitignore, 'utf8')
  } catch {
    /* no .gitignore */
  }
  if (content.includes(entry)) return
  const prefix = content && !content.endsWith('\n') ? '\n' : ''
  await appendFile(gitignore, `${prefix}${entry}\n`, 'utf8')
}
