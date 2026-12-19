import type { Handlers } from '../../shared/channels'
import {
  checkoutBranch,
  getDiff,
  gitLog,
  gitSummary,
  listBranches,
  listWorktreeBranches,
  repoRoot,
  statusHash,
  worktreeStatus
} from '../git'
import type { DiffResult } from '../../shared/types'
import { DESKTOP } from '../clients'
import { checkoutMissing, samePath } from '../services/workspaceAccess'
import { loadState } from '../state'
import { projectPath } from '../services/projects'

// Leave room in the shared channel for terminal traffic. Count escaped UTF-8
// bytes and only omit whole files so the remaining patches are still valid.
export function remoteDiff(result: DiffResult, budget = 16 * 1024 * 1024): DiffResult {
  if (result.kind !== 'ok') return result
  const files = result.files.filter((file) => {
    const size = Buffer.byteLength(JSON.stringify(file)) + 1
    if (size > budget) return false
    budget -= size
    return true
  })
  return { ...result, files, truncated: result.truncated + result.files.length - files.length }
}

export function gitHandlers() {
  return {
    'diff:get': async (p, client) => {
      const workspace = p.allChanges ? loadState().workspaces.find((w) => samePath(w.path, p.cwd)) : undefined
      const result = await getDiff(
        p.cwd,
        p.ref,
        p.full,
        !!p.allChanges && workspace?.kind !== 'main',
        workspace?.baseSha
      )
      return client === DESKTOP ? result : remoteDiff(result)
    },
    'diff:statusHash': (p) => statusHash(p.cwd),
    'git:log': (p) => gitLog(p.cwd, p.skip),
    'git:summary': (p) => gitSummary(p.cwd),
    'git:repoRoot': (p) => repoRoot(projectPath(p.cwd)),
    'git:branches': (p) => listBranches(p.cwd),
    'git:worktreeBranches': (p) => listWorktreeBranches(projectPath(p.cwd)),
    'git:checkout': (p) => checkoutBranch(p.cwd, p.branch),
    'git:worktreeStatus': async (p) => {
      const workspace = loadState().workspaces.find((w) => w.id === p.workspaceId)
      if (!workspace) throw new Error('Workspace not found')
      if (checkoutMissing(workspace.path)) return { dirty: false, hasOwnCommits: false, missing: true }
      return worktreeStatus(workspace.path, workspace.baseSha, workspace.branch)
    }
  } satisfies Partial<Handlers>
}
