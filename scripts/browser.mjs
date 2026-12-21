#!/usr/bin/env node
import { constants, copyFileSync, existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
function option(name) {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const value = args[index + 1]
  if (!value) throw new Error(`${name} requires a value`)
  args.splice(index, 2)
  return value
}
try {
  const dev = args.includes('--dev')
  if (dev) args.splice(args.indexOf('--dev'), 1)
  const infoPath = option('--info') ?? (dev ? undefined : process.env.VIDE_BROWSER_INFO)
  const workspace = option('--workspace')
  const tabId = option('--tab')
  const out = option('--out')
  const since = option('--since')
  const action = args.shift() ?? 'help'
  if (['help', '--help', 'instructions', '--instructions'].includes(action)) {
    console.log(`Vide browser control (desktop app must be running)
node scripts/browser.mjs [--info PATH | --dev] [--workspace ID_OR_PATH] ACTION [VALUE] [--tab ID] [--since SNAPSHOT_ID]

Actions: workspaces, list, open URL|FILE, navigate URL|FILE, back, forward, reload, recover,
         close, select, snapshot, run [STEP...], click REF, hover REF, fill REF TEXT, type TEXT,
         press KEY, scroll up|down|left|right [PIXELS], scroll REF,
         upload REF FILE..., wait TEXT, viewport WIDTHxHEIGHT|off,
         downloads [--tab ID], download wait --tab ID [--after DOWNLOAD_ID] [--timeout MS],
         download wait --id DOWNLOAD_ID, download save --id DOWNLOAD_ID --out FILE,
         eval JAVASCRIPT, screenshot --out FILE, console, network [URL_PART], cdp
Workspace defaults to the closest workspace containing the current directory.
Tab defaults to the last listed tab. cdp prints endpoint and authentication headers.
VIDE_BROWSER_INFO is provided to new Vide terminals; --info and --dev override it.
Help and instructions work even when Vide is not running.

AGENT WORKFLOW
Use Vide's in-app browser to preview and test web pages. Reuse its embedded page
instead of launching a separate browser. Run this script by absolute path when
working in another project, keeping your current directory in that workspace.

1. Run list to discover the current workspace's tabs.
   If the workspace cannot be resolved, run workspaces and pass --workspace ID.
2. Reuse a suitable tab, or run open http://localhost:PORT to create one.
3. Pass --tab TAB_ID explicitly on subsequent commands. The default is the last
   listed tab, which may differ from the tab the user currently has selected.
4. Run snapshot --tab TAB_ID. Copy the versioned refs from its outline.
   Use run for one action or a predictable sequence, one step per argument:
     run --tab TAB_ID 'click @s12e3'
     run --tab TAB_ID 'fill @s13e1 hello world' 'press Enter' 'wait Results'
   Or pipe one step per line on stdin. No shell expansion occurs in run.
   Steps (up to 32): click REF, hover REF, fill REF TEXT, type TEXT, press KEY,
   scroll REF, scroll up|down|left|right [PIXELS], wait TEXT, optional final snapshot.
   Text is the rest of the line or a JSON string. Use "" to clear a field.
   press accepts Enter, Tab, Shift+Tab, Meta+a, arrows and single characters.
   Use upload REF FILE... separately for local files.
   run, individual interactions and upload return one automatic final snapshot.
   Stop when you need to see the next page. Use wait TEXT (15s) as the last
   action for asynchronous updates. On failure check the page before retrying.
   Only the latest refs for this tab work, including refs inside iframes.
   For a smaller update, add --since s13 using your last Snapshot ID. A delta
   gives the new ref prefix and changed lines. Otherwise you get a full outline.
5. Inspect with eval, console, network, or screenshot --out /tmp/vide-page.png.
   network [URL_PART] lists the tab's recent requests with status codes.
   viewport 390x844 renders the tab at phone size; viewport off restores it.
6. Downloads save automatically to the system Downloads folder. Before clicking,
   run downloads --tab TAB_ID and note the first ID. After clicking, run
   download wait --tab TAB_ID --after PREVIOUS_ID (omit --after if the list
   was empty). Without --after, wait uses the latest download or waits for
   the first. Default timeout is 60000 ms. Use download save --id ID --out FILE
   to copy it without overwriting. Run downloads without --tab for all tabs
   in this workspace, including closed tabs and popups.
7. For anything the commands above cannot do, run --tab TAB_ID cdp and parse
   the returned JSON directly in a Playwright script. It contains a private
   access token; do not echo it into chat, logs, or committed files.

PLAYWRIGHT
Use an available playwright-core installation. Given the parsed cdp result:

  const browser = await chromium.connectOverCDP(connection.endpoint, {
    headers: connection.headers
  })
  try {
    const page = browser.contexts()[0].pages()[0]
    await page.getByRole('textbox', { name: 'Email' }).fill('me@example.com')
    await page.screenshot({ path: '/tmp/vide-page.png' })
  } finally {
    await browser.close() // Disconnects without closing the user's tab.
  }

Each endpoint exposes the requested tab and its popup descendants. Use
page.waitForEvent('popup') to receive new popup pages, then interact with them
normally. page.close() closes the corresponding tab; browser.close() only
disconnects. Open unrelated tabs through this CLI, not browser.newContext()
or context.newPage(). Keep the tab alive while using it;
it can remain in the background. Only one debugger can attach per tab, so close
that tab's DevTools or disconnect the other client if it is busy. Leave tabs open
when finished unless the user asks you to close them. The page uses the project's
real signed-in session: stay within the user's requested task.

TROUBLESHOOTING
- Vide's desktop app must be running for commands other than help/instructions.
- Use --info PATH if VIDE_BROWSER_INFO is missing or points to another instance.
- After Vide restarts, rerun cdp to obtain fresh connection details.
- Unknown ref or element gone: run snapshot again and use the new refs.
- If a page crashes, try reload --tab TAB_ID. If native-object errors persist,
  run list, then recover --tab TAB_ID once to rebuild that tab at its saved URL.
  Recovery preserves the tab ID and project session but resets page state and
  disconnects CDP clients; rerun cdp and reconnect with fresh page handles.
  If the tab has disappeared, open its URL again. Do not retry interactions
  that may already have submitted a form or changed data without checking.
- A sandbox may block loopback access. Request the tool's network permission
  rather than disabling authentication or changing the server's bind address.`)
    process.exit(0)
  }
  const base =
    process.platform === 'darwin'
      ? join(homedir(), 'Library/Application Support')
      : process.platform === 'win32'
        ? process.env.APPDATA
        : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'))
  const info = JSON.parse(
    readFileSync(infoPath ?? join(base, 'vide', `browser-control${dev ? '.dev' : ''}.json`), 'utf8')
  )
  const headers = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' }
  if (action === 'workspaces') {
    const response = await fetch(`${info.endpoint}/workspaces`, { headers })
    if (!response.ok) throw new Error(`Browser connection failed (${response.status}); is Vide running?`)
    console.log(JSON.stringify(await response.json(), null, 2))
    process.exit(0)
  }
  const cwd = resolve(workspace ?? process.cwd())
  async function command(action, tabId, value) {
    const response = await fetch(`${info.endpoint}/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId: workspace, cwd, action, tabId, value, since })
    })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error ?? 'Browser command failed')
    return data.result
  }
  async function download() {
    const subcommand = args.shift()
    let id = option('--id')
    const after = option('--after')
    const timeout = Number(option('--timeout') ?? 60_000)
    if (args.length || !['save', 'wait'].includes(subcommand)) throw new Error('Use download wait or download save')
    if (subcommand === 'save' && (!id || !out || after)) throw new Error('Use download save --id ID --out FILE')
    if (!tabId && !id) throw new Error('download wait requires --tab TAB_ID or --id DOWNLOAD_ID')
    if (after && id) throw new Error('Use either --after or --id')
    if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error('--timeout must be positive milliseconds')
    const until = Date.now() + timeout
    while (true) {
      const rows = await command('downloads', tabId)
      let row
      if (id) {
        row = rows.find((item) => item.id === id)
        if (!row) throw new Error('Download not found in this workspace or tab')
      } else if (after) {
        const index = rows.findIndex((item) => item.id === after)
        if (index < 0) throw new Error('Previous download not found. Check downloads before retrying.')
        row = rows[index - 1]
      } else row = rows[0]
      if (row) {
        // Stay with this transfer even if another download starts while we wait.
        id = row.id
        if (row.state === 'completed') {
          if (!lstatSync(row.savePath, { throwIfNoEntry: false })?.isFile())
            throw new Error('Downloaded file is unavailable')
          if (subcommand === 'save') {
            copyFileSync(row.savePath, out, constants.COPYFILE_EXCL)
            console.log(out)
          } else console.log(JSON.stringify(row, null, 2))
          break
        }
        if (row.state !== 'progressing' || subcommand === 'save') throw new Error(`Download ${id} is ${row.state}`)
      }
      const remaining = until - Date.now()
      if (remaining <= 0) throw new Error('Timed out waiting for download. Check downloads before retrying.')
      await sleep(Math.min(remaining, 250))
    }
  }
  if (action === 'downloads') console.log(JSON.stringify(await command('downloads', tabId), null, 2))
  else if (action === 'download') await download()
  else {
    const selected = ['open', 'list'].includes(action) ? undefined : (tabId ?? (await command('list')).at(-1)?.id)
    if (!['open', 'list'].includes(action) && !selected) throw new Error('Open a tab first')
    if (action === 'run' && !args.length && process.stdin.isTTY)
      throw new Error('Pass one command per argument or pipe commands to run on stdin')
    let value = args.join(' ')
    if (action === 'run') value = args.length ? args.join('\n') : readFileSync(0, 'utf8')
    if (action === 'upload') value = [args[0], ...args.slice(1).map((file) => resolve(file))].join('\n')
    if (['open', 'navigate'].includes(action) && args.length === 1 && existsSync(args[0]))
      value = pathToFileURL(resolve(args[0])).href
    const result = await command(action, selected, value || undefined)
    if (action === 'screenshot') {
      if (!out) throw new Error('screenshot requires --out FILE')
      writeFileSync(out, Buffer.from(result.base64, 'base64'))
      console.log(out)
    } else if (action === 'cdp')
      console.log(JSON.stringify({ ...result, headers: { Authorization: headers.Authorization } }, null, 2))
    else if (typeof result === 'string' && action !== 'eval') console.log(result)
    else console.log(JSON.stringify(result, null, 2))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
