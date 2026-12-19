[← Vide](../README.md)

# Workspaces and sessions

A **project** is a folder. A **workspace** is a working directory within that project.
All the agent and shell tabs in a workspace see the same files.

## Choosing where to work

| I want to… | Use |
| --- | --- |
| Work directly in a folder, with or without Git | **Main**, the permanent workspace for the folder |
| Run a test against an agent’s uncommitted edits | **+** beside the terminal tabs → **Shell** |
| Give another agent its own branch and files | **New Workspace** (`⌘N` or `Ctrl+Shift+N`) |
| Start in another folder or adopt an orphaned Vide worktree | **New Agent** (`⌘T` or `Ctrl+Shift+T`) |

### What Vide creates

For a workspace named `quick-search`, Vide creates the branch `vide/quick-search`
and checks it out in `.vide/worktrees/quick-search` under the repository root.
It adds `.vide/worktrees/` to `.gitignore` if needed and appends a number to
avoid existing branches and paths that belong to saved workspaces.

By default, the starting point is Main’s current commit. To choose another,
pick a local branch or a fetched `origin` branch, listed by latest commit date.
Run `git fetch origin` first if you need newer remote commits.

Uncommitted edits, ignored files and untracked files stay in Main.
Worktrees share machine resources, so use different ports when starting
multiple development servers.

### Project lifecycle scripts

To prepare new worktrees or clean up before deletion, create
`.vide/config.json` in Main. Both commands are optional. For example,
this project uses a POSIX shell and needs a local development file.

```json
{
  "scripts": {
    "setup": "cp \"$VIDE_ROOT_PATH/.env.local\" .env.local && pnpm install",
    "teardown": "pnpm run cleanup"
  }
}
```

Vide reads the commands from Main, including uncommitted changes to that
file. Each command runs in the worktree using your configured shell,
with `VIDE_ROOT_PATH` pointing to Main and `VIDE_WORKSPACE_PATH` pointing
to the checkout. Use non-interactive commands that finish within ten minutes.

- **Setup** runs once after creation, before the first worker or terminal
  starts. Opening an existing worktree skips setup.
- **Teardown** runs before Vide stops terminals and removes a worktree.
  Closing a terminal alone skips teardown.

Review the command in chat or on the device that initiated the operation.
Choose **Run once**, or trust the command for this project until Vide quits.
Changing the command or shell requires approval again. Only trust projects
and branches you know, since the same command can run different code in
different checkouts.

On failure, the approval card shows the end of the output. **Retry** runs
the command again in the same folder. Cancelling leaves the worktree in
place. Failed setup prevents launch and failed teardown prevents deletion.
Script output is visible to devices sharing the chat while the retry is
pending. Vide omits it from chat history and the coordinator's tool result.

### Reviewing and closing

- The top bar shows the branch, commits ahead and behind, and file counts. In Main, click the branch to switch branches. **IDE** opens the workspace in VS Code.
- Open **Diff** (`⌘D` or `Ctrl+Shift+D`) to inspect highlighted changes, including untracked files. Select a commit to review its diff. Press `a` to compare against the workspace’s starting commit. When that commit is unavailable, Vide tries the merge base with Main, then shows only uncommitted changes. The diff header identifies the comparison. Main always shows uncommitted changes in this mode.
- Closing a terminal leaves the checkout in place. Confirming **Delete Workspace** removes all files in that checkout, including ignored files and files created during teardown. Vide checks the saved workspace branch even if you switched branches. It cleans up a generated branch still at its starting commit. For a branch with changes, leave **Also delete branch** unchecked to keep it.
- If the checkout has already been removed outside Vide, deleting the saved workspace skips teardown and leaves Git branches alone.
- Removing an orphaned worktree keeps its branch. If it contains local changes, untracked files, or ignored files, Vide asks you to confirm discarding them on the device where you requested removal. Cancel to keep the checkout.

## Configuration

Open **Settings** from the sidebar or the command palette. To edit
`config.json` directly, use the shortcuts below. On macOS, the file lives at
`~/Library/Application Support/vide/config.json`.

After editing the file, use **Reload config** and reopen Settings. Vide refuses
to save over changes made on disk since the last load. For symlinked settings
and agent hook files, Vide updates the target and keeps the link intact.

| Action | macOS | Windows |
| --- | --- | --- |
| Open config file | `⌘,` | `Ctrl+Shift+,` |
| Reload config | `⌘⇧R` | `Ctrl+Shift+R` |

Vide uses `$SHELL` (falling back to `/bin/zsh`) on macOS and Windows PowerShell
on Windows. You can set a different shell, including `pwsh.exe`, `cmd.exe`, or
Git Bash. On Windows, use `Ctrl+Shift+C` and `Ctrl+Shift+V` for copy and paste.
`Ctrl+C` and `Ctrl+D` go to the terminal. Some labels still show Mac shortcuts.

### Agent commands

The default agent commands are `claude`, `codex --no-daemon`, `opencode`, `agy`,
and `freehand`. Vide also includes a plain shell. Here’s a partial configuration
showing two built-in agents.

```json
{
  "agentKinds": [
    {
      "id": "claude",
      "name": "Claude Code",
      "command": "claude",
      "color": "#d97757"
    },
    {
      "id": "codex",
      "name": "Codex CLI",
      "command": "codex --no-daemon",
      "color": "#4a9eff"
    }
  ]
}
```

Keep each `id` stable across sessions. The `name` and `color` identify the agent in
the UI. Only the built-in Claude and Codex commands support Chat tasks and session recovery.
Leave the command empty to open a shell. Provider IDs must be unique and
nonempty. Vide seeds built-in providers when it first creates `config.json`.
You can remove any or all providers. Your choices survive a restart and
existing live terminals stay accessible. **Restore Defaults** replaces the
provider list with the built-in set. Invalid configuration stops startup
and leaves the file in place for you to correct.

## Status and hooks

Claude Code and Codex report activity through hooks. The sidebar shows what
each agent is doing, flags requests for input, and marks replies you haven’t
read. Other CLIs and shells appear idle. `⌘E` or `Ctrl+Shift+E` cycles through
terminals, prioritizing recent status changes.

At startup, Vide merges its entries into `~/.claude/settings.json` and
`~/.codex/hooks.json` when their parent directories exist. It preserves other
hooks and leaves invalid JSON untouched. The hooks run `litemux hook <event>`
for status and `vide-session-hook` for recovery. They’re inactive outside Vide
terminals. Vide also installs the [browser skill](browser.md#agent-control).

If Codex status is missing or updates the wrong tab, check the following.

1. Review and trust Vide’s entries in the Codex `/hooks` menu when prompted.
2. Keep `--no-daemon` in the Codex command. This lets hooks inherit each terminal’s session instead of sharing the server’s environment.
3. Start a new tab or run `codex --no-daemon resume` to pick up the change.

## Session recovery

**Before upgrading to full session IDs**, close the terminal tabs in the
previous version. If any are still running, the new version stops startup and
leaves those processes running. Reopen the previous version to close them.

Before opening a new terminal, check **Settings → Agent Providers**. Remove
the old `{prompt}` placeholder from saved commands. Chat delegation and
recovery require exactly `claude` or `codex --no-daemon` for the corresponding
built-in provider. **Restore Defaults** replaces all custom providers, so
edit individual commands to keep your customizations.

**After quitting Vide**, [litemux](https://github.com/frozturk/litemux) keeps
your processes running in the background. Vide reattaches to open tabs with
their scrollback on the next launch. Explicitly closing a tab excludes it from
recovery.

**After a reboot**, running processes are gone. Starting with v0.2.15,
Vide can reopen Claude Code and Codex conversations in their
original tabs and folders. Check the last turn before continuing.

- Use the default launch commands and open a fresh tab after upgrading. On session start and prompt submission, the hook saves the provider’s conversation ID for that tab in Vide’s data folder. For Claude Code it also saves the transcript location so [Vide Chat](chat.md#inspect-a-worker) can read the selected session on demand. The CLI keeps the conversation history.
- If the terminal is gone, Vide uses `claude --resume <id>` or `codex --no-daemon resume <id>`. If recovery fails, Vide keeps the tab for another attempt on the next launch.
- Shells, other agents, custom commands, and tabs without a saved ID can only reattach while their original terminal is still running.
