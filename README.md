<h1 align="center">
  <img src="build/icon.svg" width="38" height="38" align="top" alt=""> Vide
</h1>

<p align="center">
  <strong>One terminal app for parallel coding agents.</strong><br>
  Give each task a Git worktree, see who needs input, and review changes in one window.
</p>

<p align="center">
  <a href="https://github.com/frozturk/vide/releases/latest"><strong>Download</strong></a>
  · <a href="#quickstart">Quickstart</a>
  · <a href="#shortcuts">Shortcuts</a>
  · <a href="#guides">Guides</a>
</p>

![Vide showing Claude Code adding search while Codex waits for input on map layers and another agent works on trip export](docs/assets/workspaces.png)

## Quickstart

[Get the latest release](https://github.com/frozturk/vide/releases/latest) for **macOS on Apple Silicon** (`.dmg`) or **Windows 10/11** (`.exe`).
Vide runs your installed CLIs, including **Claude Code**, **Codex**, **OpenCode**, **Antigravity**, and **FreeHand**. You can also start a plain shell.

<details>
<summary>Opening an unsigned build for the first time</summary>

Only continue if you trust the download. On macOS, move Vide to Applications and try to open it.
If macOS blocks it, go to **System Settings → Privacy & Security → Open Anyway**.
On Windows, choose **More info → Run anyway** if SmartScreen prompts you.

</details>

1. **Open a project.** Pick an agent on the welcome screen and select a folder. Its **Main** workspace uses the files in that folder.
2. **Run two tasks in parallel.** In a Git repo with at least one commit, press <kbd>⌘N</kbd> to launch an agent in a new workspace called `quick-search`. Ask it to add search. While it works, repeat for `map-layers`. Each agent gets a separate branch and checkout.
3. **Test in the same checkout.** Click **+** beside the agent’s tab and choose **Shell** to run tests or start a dev server. Open **Browser** to try the app and **Diff** to review the changes.

On Windows, use <kbd>Ctrl</kbd> + <kbd>Shift</kbd> in place of <kbd>⌘</kbd>.

## When several agents are running

**Coordinate workers in [Vide Chat](docs/chat.md#track-tasks-and-review-results).** Ask Vide to split a request into parallel tasks. Each new worker gets its own Git worktree. Follow progress, answer questions, and open diffs from the same conversation.

![Vide Chat showing the quick-search result, map-layers waiting for input, and trip-export still working](docs/assets/orchestration.png)

**Find the next question.** The sidebar shows what Claude Code and Codex are doing, flags **Needs input**, and marks unread replies. Press <kbd>⌘E</kbd> to cycle through terminals, starting with recent status changes. Vide installs [status hooks](docs/workspaces.md#status-and-hooks) at startup. Review and trust Vide’s entries in Codex’s `/hooks` menu when prompted.

**Pick up where you left off.** Quit Vide with tabs open and [litemux](https://github.com/frozturk/litemux) keeps the terminals running. Reopen Vide to reconnect with scrollback intact. Closing a tab ends that terminal and keeps its workspace.

## Workspace browser

Start your dev server in a shell tab, click **Browser**, and enter its local URL to test the app alongside your agent’s terminal. Each workspace [remembers its own browser tabs](docs/browser.md#tabs-and-sign-ins).

![A map app showing recent places in Vide’s browser beside the code diff for the search shortcut](docs/assets/browser.png)

## End-to-end encrypted remote access

Vide uses WebRTC to connect your phone or another computer directly to your desktop. This peer-to-peer connection carries terminal input and output, chats, and diffs with end-to-end encryption. The [relay](docs/web-access.md#cloudflare-relay) handles discovery, signaling, and access changes.

![A phone and desktop exchanging data over a direct, end-to-end encrypted WebRTC connection](docs/assets/webrtc.png)

### Vide on multiple computers

[Pair two desktops](docs/web-access.md#connect-another-desktop) to see shared sessions in one workspace sidebar. Each computer chooses who has access. Select a terminal or chat to use it in the same window. Processes stay on the computer running the session.

Run `vide share report.pdf` in a Vide terminal to [offer a file](docs/web-access.md#share-a-file-from-a-terminal). On another approved device, open the same terminal and choose **Shared files → View**.

### Vide on your phone

Open the workspace drawer to see who needs input, reply in the same terminal you left open on desktop, and review the diff from your phone.

![Vide’s mobile web app showing the workspace drawer, a reply to Claude Code, and the Git diff for quick-search](docs/assets/mobile.png)

Keep Vide running on your computer, [enroll your phone](docs/web-access.md#on-a-phone-or-another-computer) at the relay URL, then allow it in **Settings → Remote access** and compare the pairing code on both devices. Add the page to your home screen for full-screen use.

## Shortcuts

| Action | macOS | Windows |
| --- | --- | --- |
| Create a Git workspace | `⌘N` | `Ctrl+Shift+N` |
| Start an agent or shell | `⌘T` | `Ctrl+Shift+T` |
| Switch workspaces | `⌘↑` / `⌘↓` | `Ctrl+Shift+↑` / `Ctrl+Shift+↓` |
| Jump to workspace 1–9 | `⌘1`–`9` | `Ctrl+Shift+1`–`9` |
| Next tab in this workspace | `⌘S` | `Ctrl+Shift+S` |
| Cycle through agents by activity | `⌘E` | `Ctrl+Shift+E` |
| Toggle the Git diff | `⌘D` | `Ctrl+Shift+D` |
| Toggle the workspace browser | `⌘B` | `Ctrl+Shift+B` |
| Open the command palette | `⌘K` | `Ctrl+Shift+K` |
| Search terminal output | `⌘F` | `Ctrl+Shift+F` |
| Close the current tab | `⌘W` | `Ctrl+Shift+W` |
| Dismiss a dialog or overlay | `Esc` | `Esc` |

## Guides

- [Workspaces and sessions](docs/workspaces.md) — branches, custom agents, hooks, and conversation recovery after a reboot.
- [Workspace browser](docs/browser.md) — local servers, saved logins, and browser control for agents.
- [Web and mobile access](docs/web-access.md) — device enrollment, access controls, and the Cloudflare relay.
- [Development](docs/development.md) — builds, tests, packaging, and releases.

## Build from source

Install Git, [Node.js](https://nodejs.org/) (CI uses 22), and [stable Rust](https://rustup.rs/).

```sh
git clone --recurse-submodules https://github.com/frozturk/vide.git
cd vide
npm ci
npm run dev
```

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)
