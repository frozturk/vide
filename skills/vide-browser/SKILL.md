---
name: vide-browser
description: Use Vide's in-app browser to preview localhost apps, click through and fill web flows, check mobile layouts, read console errors, and take screenshots when working in Vide. Use when the user asks to open, test, check, or verify a page, a localhost URL, a UI change, or a form in the browser.
---

# Vide browser

Use Vide's in-app browser for browser work in Vide unless the user requests another browser. The desktop app must be running. Outside Vide, use this skill only when the user requests Vide's browser.

The CLI is bundled beside this skill at `scripts/browser.mjs`. Resolve that path relative to this SKILL.md and invoke it by absolute path with Node, keeping the working directory in the user's project or worktree. Run `node /absolute/path/to/scripts/browser.mjs instructions` for the full command list; do not guess commands or flags it does not list.

## Workflow

1. Run `list` to find the current worktree's tabs. Workspace selection uses the current directory; if it cannot resolve it, run `workspaces` and supply `--workspace ID`.
2. Reuse a suitable tab or `open http://localhost:PORT` (or `open ./file.html` for a local file). Pass `--tab ID` explicitly on later tab commands.
3. Run `snapshot --tab ID` to see the controls. Use `run` for one action or several predictable steps. Pass each step as a quoted argument or pipe one step per line on stdin. Use the actual refs from the latest outline.

```sh
node browser.mjs run --tab ID 'click @s12e3'
node browser.mjs run --tab ID --since s13 'fill @s13e1 hello world' 'press Enter' 'wait Results'
```

4. Read the automatic final snapshot before deciding what to do next. When you need new information, end the sequence. After navigation, only wait for expected text or finish the run. Check visual results with `screenshot --out FILE`, or use `console`, `network [URL_PART]` and `eval`.

## Downloads

Vide saves downloads automatically in the system Downloads folder. Before clicking a download link with the CLI or Playwright, run `downloads --tab ID` and note the first download ID. After clicking, run `download wait --tab ID --after PREVIOUS_ID`. Omit `--after PREVIOUS_ID` if the list was empty. Without it, wait returns the newest download, which could be an earlier file. The default timeout is 60 seconds. Use `--timeout MS` to change it.

Use the returned `savePath` or copy the completed file with `download save --id DOWNLOAD_ID --out FILE`. Existing files are never overwritten by this command. For popups or timeouts, check `downloads` across the workspace before clicking again. Use `download wait --id DOWNLOAD_ID` to follow a specific transfer. Use these commands for Playwright downloads too, since the CDP connection does not provide Playwright download events.

## Rules

- Use up to 32 steps drawn from `click`, `hover`, `fill`, `type`, `press`, `scroll` and `wait`. A final `snapshot` is implicit. Text is the rest of the line or a JSON string. Use `""` to clear a field. Run `upload` separately.
- Each returned snapshot replaces that tab's refs. Navigation clears them. Pass `--since s13` with the last snapshot ID to request only changed lines. For a delta, use the new prefix shown for retained refs. A full snapshot is returned if the controls changed or the baseline is unavailable.
- If a step fails, the remaining steps are skipped. Earlier steps may have taken effect. Check a fresh snapshot before retrying, especially after form submissions.
- `fill` replaces a field's text or picks a `<select>` option by label or value. `type` inserts text into whatever is focused. `press` takes Enter, Tab, Escape, Backspace, arrow keys, single characters, and modifiers such as `Shift+Tab`.
- `hover REF` reveals hover menus and tooltips. `scroll down 800` wheel-scrolls the page and `scroll REF` brings an element into view. `upload REF FILE...` sets files on a file input, or clicks REF (a dropzone or upload button) and fills the file chooser it opens.
- Elements inside iframes, including cross-origin ones such as payment or login widgets, appear under an `iframe` line in the snapshot and take refs like any other element.
- After an asynchronous change, use `wait TEXT` instead of sleeping.
- `viewport 390x844` renders the tab at phone size, and `viewport off` restores it. Restore it when you finish unless the user wants it kept.
- For anything these commands cannot do, run `cdp` and connect Playwright with `chromium.connectOverCDP` using its endpoint and headers. Keep the authentication token out of chat, logs, and committed files. `browser.close()` disconnects; `page.close()` closes a tab.
- Leave the user's tabs open unless asked to close them. The panel may stay hidden during automation. The browser uses the project's persistent signed-in session; perform only actions within the user's requested task, and check whether a form submission or other data-changing action took effect before retrying it.

## Troubleshooting

`VIDE_BROWSER_INFO`, supplied to new Vide terminals, selects the running app instance. `--info PATH` overrides it, and `--dev` selects the development instance. Re-read connection details after Vide restarts. If a sandbox blocks the loopback connection, request network permission rather than working around authentication.

For a crashed page, try `reload --tab ID`. If `Object has been destroyed` or similar native-object errors persist, run `list`, then `recover --tab ID` once for the affected tab. Recovery rebuilds it at its saved URL with the same tab ID and project session, resets page state, and disconnects CDP clients. If the tab has disappeared, reopen its URL.
