import { useState } from 'react'
import { closeDialog, confirmDeleteWorkspace } from '../actions'
import { useStore, type DialogState } from '../store'
import type { Workspace } from '../../../shared/types'

export function CloseDialog(): React.JSX.Element | null {
  const dialog = useStore((s) => s.dialog)
  const workspace = useStore((s) =>
    dialog?.kind === 'delete-workspace' ? s.workspaces.find((w) => w.id === dialog.workspaceId) : null
  )
  if (dialog?.kind !== 'delete-workspace' || !workspace) return null
  return <DeleteWorkspace key={workspace.id} workspace={workspace} dialog={dialog} />
}

function DeleteWorkspace({
  workspace,
  dialog
}: {
  workspace: Workspace
  dialog: Extract<DialogState, { kind: 'delete-workspace' }>
}) {
  const [deleteBranch, setDeleteBranch] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function remove(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await confirmDeleteWorkspace(dialog.hasOwnCommits && deleteBranch)
    } catch (err) {
      setBusy(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div
      className="sheet-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onMouseDown={closeDialog}
    >
      <div
        className="sheet-panel w-[480px] overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="border-b border-zinc-800 px-6 py-4 text-base font-semibold text-zinc-100">Delete Workspace</div>
        <div className="space-y-3 px-6 py-5 text-sm text-zinc-300">
          <p>
            Remove <span className="font-medium text-zinc-100">{workspace.name}</span> and stop all of its terminals?
          </p>
          <p className={dialog.dirty ? 'text-amber-400' : 'text-zinc-400'}>
            {dialog.missing
              ? 'The checkout is missing. Vide will remove the saved workspace and leave its branch alone.'
              : 'This permanently deletes all files in this workspace, including ignored files and anything created by teardown.'}
          </p>
          {dialog.hasOwnCommits && (
            <label className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2 text-xs text-zinc-400">
              <input type="checkbox" checked={deleteBranch} onChange={(e) => setDeleteBranch(e.target.checked)} />
              Also delete branch <span className="font-mono text-zinc-300">{workspace.branch}</span>
            </label>
          )}
          {error && <div className="text-xs text-red-400">{error}</div>}
        </div>
        <div className="flex justify-end gap-2 border-t border-zinc-800 px-6 py-4">
          <button onClick={closeDialog} className="rounded-lg px-4 py-2 text-sm text-zinc-400 hover:bg-zinc-800">
            Cancel
          </button>
          <button
            onClick={() => void remove()}
            disabled={busy}
            className="rounded-lg bg-red-950/50 px-4 py-2 text-sm font-medium text-red-400 disabled:opacity-40"
          >
            {busy ? 'Deleting…' : 'Delete Workspace'}
          </button>
        </div>
      </div>
    </div>
  )
}
