[← Vide](../README.md)

# Workspace browser

Click **Browser** or press `⌘B` on macOS or `Ctrl+Shift+B` on Windows to open a
browser over the current workspace’s terminal. Drag the left edge to resize
the pane. The terminal keeps its dimensions. This pane is desktop-only.

## Preview a local app

Start your dev server in a shell tab and enter its URL in the address bar.
On macOS, the local servers panel in the top bar also lets you click a port
to open it. It lists listening processes, PIDs, uptime, and working directories,
including the project and worktree for Vide workspaces. Ports 49152 and above
are hidden. **Kill** sends SIGTERM and **Force kill** sends SIGKILL.

When focus is in the page or browser toolbar, shortcuts apply to the browser.

| Action | macOS | Windows |
| --- | --- | --- |
| New tab | `⌘T` | `Ctrl+Shift+T` |
| Close tab | `⌘W` | `Ctrl+Shift+W` |
| Reload page | `⌘R` | `Ctrl+Shift+R` |
| Focus address bar | `⌘L` | `Ctrl+Shift+L` |

The toolbar also provides back, forward, reload, and detached DevTools.

## Tabs and sign-ins

**Tabs belong to a workspace.** Vide remembers each tab’s last URL across
restarts. The sidebar shows tab counts even for workspaces with no terminals.
Beyond three live background views, inactive tabs can unload. When restored,
they lose navigation history and unsaved page state. Tabs with active automation
or live popup relationships stay loaded.

**Site data belongs to a project.** Workspaces in one project share cookies,
localStorage, and IndexedDB through a persistent Electron partition. Other
projects and development builds use separate partitions. Closing a tab keeps
its site data. Vide doesn’t import the old global `vide-browser` profile.

Links and popups open as tabs in the same workspace. Login popups share the
opener’s session. Normal `window.opener`, `window.close()`, and `rel="noopener"`
behavior applies. Opener relationships end when Vide restarts.

## Agent control

Agents can use the current project's signed-in browser session, including
background tabs. At startup, Vide installs or updates its [browser skill](../skills/vide-browser/SKILL.md)
and bundled CLI in three locations.

- `~/.agents/skills/vide-browser`
- `~/.claude/skills/vide-browser`
- `~/.freehand/skills/vide-browser`

Vide leaves user-owned skills with the same name untouched. New agent sessions
discover the skill automatically. Restart existing sessions if their skill list
has already loaded. No project `AGENTS.md` changes are needed.

### Browser CLI

From the repository root, run `node scripts/browser.mjs instructions` for the
complete workflow or `node scripts/browser.mjs --help` for a command list.
Both work while Vide is closed. From another project, use the script’s
absolute path. The examples below use workspace and tab IDs from `workspaces`
and `list`.

Vide starts a separate authenticated, loopback-only browser-control server.
New terminals receive `VIDE_BROWSER_INFO`, the path to its connection file. On
restart, Vide updates the endpoint and token so existing terminals can
reconnect. The file lives under Electron's `userData`
directory as `browser-control.json` (`browser-control.dev.json` in development),
with owner-only permissions. The companion CLI can also take `--info PATH`.

```sh
node scripts/browser.mjs workspaces
node scripts/browser.mjs --workspace WORKSPACE_ID open http://localhost:3000
node scripts/browser.mjs --workspace WORKSPACE_ID list
node scripts/browser.mjs --workspace WORKSPACE_ID --tab TAB_ID eval 'document.title'
node scripts/browser.mjs --workspace WORKSPACE_ID --tab TAB_ID screenshot --out /tmp/page.png
node scripts/browser.mjs --workspace WORKSPACE_ID --tab TAB_ID console
node scripts/browser.mjs --workspace WORKSPACE_ID --tab TAB_ID cdp
```

Without `--workspace`, the CLI finds the workspace containing the current working
directory. Without `--tab`, commands target the last listed tab, which can
differ from the selected tab.

### Running a sequence

Use `run` for one or more browser actions. Pass one quoted command per argument
or pipe commands on stdin. Use the versioned refs from the latest snapshot
of that tab. For example, if the search field is `@s12e1`, run the following.

```sh
node scripts/browser.mjs snapshot --tab TAB_ID
node scripts/browser.mjs run --tab TAB_ID <<'EOF'
fill @s12e1 "hello world"
press Enter
wait Results
EOF
```

A run checks the instructions before acting and returns one final snapshot.
Individual clicks, edits, key presses, scrolls, hovers, uploads and waits also
return a snapshot. Every snapshot replaces the previous refs. Pass
`--since SNAPSHOT_ID` to request a smaller update when the controls are
unchanged. Stop at decisions and page transitions. If a step fails, inspect
the page before retrying because earlier actions are not rolled back.

### Uploading files

Use the latest snapshot ref for a file input, or for a button or dropzone
that opens one. Run `upload` separately from `run`. It clicks the button for
you, so skip the initial click.

```sh
node scripts/browser.mjs snapshot --tab TAB_ID
node scripts/browser.mjs upload --tab TAB_ID @s12e3 "./files/report draft.pdf"
```

Replace `@s12e3` with the ref from your snapshot. Paths resolve from the
current directory. For inputs that accept multiple files, pass each path as a
separate argument. Check the page after selection. Some sites upload immediately
and others require a separate submit step.

### Downloading files

When a website starts a download, Vide saves the file to the system Downloads
folder without a dialog. Duplicate names get a number, such as `report (1).pdf`.
Use **Downloads** in the browser toolbar to see progress, cancel a transfer,
open a file or show it in its folder. Each workspace keeps its active downloads
and up to 200 finished entries across tabs. **Clear history** keeps files on disk.
Downloads still running when Vide quits appear as interrupted after restart.

The CLI can retrieve a file even if the initiating tab has closed. For an export,
list downloads before clicking and use the newest ID as a starting point.

```sh
node scripts/browser.mjs downloads --tab TAB_ID
node scripts/browser.mjs click --tab TAB_ID @s12e3
node scripts/browser.mjs download wait --tab TAB_ID --after PREVIOUS_ID
node scripts/browser.mjs download save --id DOWNLOAD_ID --out ./report.pdf
```

Replace the click ref with one from the latest snapshot. If the first list was
empty, omit `--after PREVIOUS_ID`. With `--after`, the command waits for the
first download started after that ID, even if it already finished. Without it,
the command selects the newest download or waits for the first one.
Use `download wait --id DOWNLOAD_ID` for a specific transfer. The default
timeout is 60 seconds. Pass `--timeout 120000` for two minutes.

The wait result includes the ID, filename and save path. The save command
copies a completed file to a new path relative to the CLI's current directory.
It refuses to overwrite an existing file. Run `downloads` without `--tab` to
find downloads from any tab in this workspace, including popups.
For a Playwright click, use these same CLI commands to track and copy the file.
Vide's CDP connection does not implement Playwright's download events.

### Playwright

The `cdp` command returns an endpoint and authentication headers. A Playwright
client can attach to the existing page.

```js
import { chromium } from 'playwright-core'

// Use the JSON returned by the cdp command. It contains a local access token.
const connection = JSON.parse(connectionJson)
const browser = await chromium.connectOverCDP(connection.endpoint, {
  headers: connection.headers
})
try {
  const page = browser.contexts()[0].pages()[0]
  await page.getByRole('textbox', { name: 'Email' }).fill('me@example.com')
  await page.screenshot({ path: '/tmp/page.png' })
} finally {
  await browser.close() // Disconnects and leaves the user's tab open.
}
```

Each connection exposes only the requested tab and its popup descendants.
Use `page.waitForEvent('popup')` to capture a popup. Create unrelated tabs
through the Vide API or CLI. Browser-wide management commands are unavailable.

Close DevTools before attaching because a tab supports one debugger client
at a time. Disconnecting leaves the user’s tabs open. Calling `page.close()`
explicitly closes that tab.
