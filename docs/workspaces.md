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
resolve branch name collisions.

By default, the starting point is Main’s current commit. To choose another,
pick a local branch or a fetched `origin` branch, listed by latest commit date.
Run `git fetch origin` first if you need newer remote commits.

Uncommitted edits in Main stay there. Vide also tries to copy local `.env*`
files, including ignored ones, into the new checkout. Worktrees share machine
resources, so use different ports when starting multiple development servers.

### Reviewing and closing

- The top bar shows the branch, commits ahead and behind, and file counts. In Main, click the branch to switch branches. **IDE** opens the workspace in VS Code.
- Open **Diff** (`⌘D` or `Ctrl+Shift+D`) to inspect highlighted changes, including untracked files. Select a commit to review its diff.
- Closing a terminal leaves the checkout in place. Deleting a workspace with uncommitted changes requires typed confirmation. Vide keeps branches with their own commits unless you select branch deletion.

## Configuration

Open **Settings** from the sidebar or the command palette. To edit
`config.json` directly, use the shortcuts below. On macOS, the file lives at
`~/Library/Application Support/vide/config.json`.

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
      "command": "claude {prompt}",
      "color": "#d97757"
    },
    {
      "id": "codex",
      "name": "Codex CLI",
      "command": "codex --no-daemon {prompt}",
      "color": "#4a9eff"
    }
  ]
}
```

Keep each `id` stable across sessions. The `name` and `color` identify the agent in
the UI. Vide strips the `{prompt}` placeholder from `command` before launch.
Leave the command empty to open a shell. Vide fills in missing built-in agents
when it loads the file.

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

**After quitting Vide**, [litemux](https://github.com/frozturk/litemux) keeps
your processes running in the background. Vide reattaches to open tabs with
their scrollback on the next launch. Explicitly closing a tab excludes it from
recovery.

**After a reboot**, running processes are gone. Starting with v0.2.15,
Vide can reopen Claude Code and Codex conversations in their
original tabs and folders. Check the last turn before continuing.

- Use the default launch commands and open a fresh tab after upgrading. On session start and prompt submission, the hook saves the provider’s conversation ID for that tab in Vide’s data folder. The CLI keeps the conversation history.
- If the terminal is gone, Vide uses `claude --resume <id>` or `codex --no-daemon resume <id>`. If recovery fails, Vide keeps the tab for another attempt on the next launch.
- Shells, other agents, custom commands, and tabs without a saved ID can only reattach while their original terminal is still running.
