[← Vide](../README.md)

# Development

Vide uses Electron, electron-vite, React 19, TypeScript, Tailwind CSS v4,
Zustand, xterm.js, and `@git-diff-view/react`. The terminal server
[litemux](https://github.com/frozturk/litemux), the [session hook](../session-hook) and the [terminal CLI](../session-hook/src/bin/vide.rs)
are written in Rust.

## Local setup

Follow [Build from source](../README.md#build-from-source) to clone the repo,
install dependencies, and start the app. If you cloned without submodules,
run `git submodule update --init --recursive` first. If Electron’s binary
download failed during installation, retry with `node node_modules/electron/install.js`.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Build the Rust binaries and start Electron with hot reload |
| `npm run build:litemux` | Build the native binaries without starting Vide |
| `npm run test:litemux` | Run the litemux Rust tests |
| `npm run typecheck` | Check the main process and renderer |
| `npm run format` | Format TypeScript, JavaScript and CSS across the app, scripts and Worker |
| `npm run format:check` | Check formatting with the same Prettier rules as CI |
| `npm test` | Run the Vitest suite |
| `npm run test:startup` | On macOS, build Vide and check startup, terminal recovery and reload, Settings conflicts and quit prompts in a temporary profile |
| `npm run test:rtc` | Build Vide and exercise desktop and browser WebRTC connections |
| `npm run build` then `npm start` | Preview the compiled app |
| `npm run package` | Package for the current platform in `dist/` |

Build the native binaries before running integration tests.
The [build workflow](../.github/workflows/build.yml) runs checks and packaging
on macOS and Windows, runs the WebRTC smoke test on macOS, and checks the Worker on Linux. The Apple Silicon job starts on `macos-15`. If GitHub
cannot allocate a runner, use **Re-run failed jobs** to request `macos-latest`.

## Runtime state

Vide starts litemux on demand and connects over `127.0.0.1` using a token from
the litemux connection file in Electron’s user data directory. Each terminal
uses the full agent UUID after the runtime prefix, for example
`vide-1a19b014-a675-42bb-8ed9-a6e9a130ad0e`. Changing a provider name or
directory leaves the session ID intact.

Before upgrading, close the old build’s terminal tabs there. Quitting the
old build leaves them running. If Vide detects old session names, startup
stops before cleanup or resume. Reopen the previous build to close them.
Development and production have separate terminal servers.

Startup shares one session inventory between cleanup and recovery. Vide reaps
orphaned sessions only after loading a valid workspace file. If the file is
missing, Vide starts empty and skips cleanup. Invalid or unreadable files stop
startup before any sessions are reaped. Preserve the file and repair it or
restore a valid backup before relaunching. Each saved project needs exactly
one Main workspace and every saved terminal needs its full UUID.

A litemux exit frame confirms process termination. Losing an attachment
without an exit frame triggers a session check and reconnect with backoff.
Closing a view cancels its reconnect attempts. Only explicit terminal closure
or an operation that needs to stop a terminal sends a kill request.
The compact dock waits for the current terminal attachment before enabling
Send and the keyboard controls. In both layouts, the remote terminal buffers
physical keystrokes until attachment succeeds. Switching away or losing the
connection discards pending input. During WebRTC recovery, Vide keeps drafts
and pending requests, drops keystrokes, and reattaches the visible terminal
when the connection returns. Ctrl applies only to the active compact terminal.
When a viewer leaves a disconnected tab, its sidebar returns to the session's
last known activity.

The main process owns workspace state. `state:load` combines saved terminals
with the current Chat worker tabs in one snapshot. A worker moving to a
terminal can disappear from `chat:changed` before the new terminal appears
in the renderer. Chat assigns each native worker an ID after workspace setup.
The same ID follows the worker through a handoff in either direction.
Use the complete snapshot for draft cleanup. Compact terminal
and native worker composers share one in-memory draft per agent. Only the
presence of unsent content is reported to the desktop for quit confirmation.

Services commit changes against the
latest snapshot through `updateState` in [state.ts](../src/main/state.ts).
Register IPC contracts, local access and change notifications in
[channels.ts](../src/shared/channels.ts) and implement handlers under
[src/main/ipc](../src/main/ipc).

| Resource | `npm run dev` | Production |
| --- | --- | --- |
| Session prefix | `vide-dev-` | `vide-` |
| Terminal connection | `litemux.dev.json` | `litemux.json` |
| Workspace state | `state.dev.json` | `state.json` |
| Browser control | `browser-control.dev.json` | `browser-control.json` |
| Relay enrollment | `relay-v3.dev.json` | `relay-v3.json` |

Development and production keep their terminal sessions and browser partitions
separate. Both use the same [agent configuration and hook locations](workspaces.md#configuration).

## WebRTC verification

Run `npm run test:rtc` from the repository root. It builds Vide, pairs two
temporary Electron peers, transfers large text and binary messages, and
reconnects with pinned keys after dropping the first offer. Chromium runs the
built web app, interrupts startup and an in-flight request, and checks that
both reconnect without another pairing prompt. It also checks malformed
replies, workspace deletion dialogs and access revocation.

The test uses the built sandbox preload, real WebRTC and the configured STUN
server. Signaling runs on localhost with temporary identities and sample data.

Install dependencies with `npm ci` in both the root and `relay/`. Run `npm test`
in `relay/` to build the viewer and exercise asset compatibility, local signaling,
reconnection and revocation with Miniflare.

## Releases

Update the version in `package.json` and the lockfile, then commit the change.
Tag that commit with the matching version and push the tag.

```sh
version=$(node -p "require('./package.json').version")
git tag "v$version"
git push origin "v$version"
```

CI builds and publishes the Windows installer and Apple Silicon disk image
in a GitHub release. When changing the web protocol, coordinate the
[relay deployment](web-access.md#protocol-compatibility) with the app release.
