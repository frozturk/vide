import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { ensureServer, listSessions, request } from '../src/main/litemux'

// Run the compiled app with its own profile, home and real litemux server.
// The only intercepted UI is Electron's blocking native dialogs.
async function smoke() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vide-startup-')))
  const info = join(root, 'litemux.json')
  const state = join(root, 'state.json')
  const id = randomUUID()
  const current = 'vide-' + id
  const old = 'vide-shell-test-' + id.slice(0, 8)
  const cold = randomUUID()
  const shell = join(root, 'test-shell')
  const run = (mode: string) => {
    const result = spawnSync(require('electron'), [__filename, '--user-data-dir=' + root], {
      env: {
        HOME: root,
        SHELL: mode === 'resume' ? shell : '/bin/sh',
        PATH: '/usr/bin:/bin',
        VIDE_TEST_PROFILE: root,
        VIDE_TEST_MODE: mode,
        VIDE_TEST_ID: id
      },
      stdio: 'inherit',
      timeout: 30000
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, mode)
    assert.ok(existsSync(join(root, mode)), mode)
  }
  try {
    const original = JSON.stringify({
      version: 2,
      projects: [{ id: 'p', rootPath: root, name: 'Test', createdAt: 1 }],
      workspaces: [
        { id: 'w', projectId: 'p', path: root, name: 'Main', kind: 'main', createdAt: 1 },
        { id: 'missing', projectId: 'p', path: join(root, 'missing'), name: 'Missing', kind: 'worktree', createdAt: 2 }
      ],
      agents: [{ id, workspaceId: 'w', kindId: 'shell', cwd: root, createdAt: 1 }]
    })
    writeFileSync(state, original)
    await ensureServer(join(process.cwd(), 'litemux/target/release/litemux'), info)
    for (const name of [current, old]) {
      await request(info, {
        op: 'spawn',
        name,
        cwd: root,
        argv: ['/bin/sh'],
        env: { HOME: root, PATH: '/bin:/usr/bin' },
        cols: 80,
        rows: 24
      })
    }
    const before = await listSessions(info)
    run('blocked')
    assert.equal(readFileSync(state, 'utf8'), original)
    assert.deepEqual(await listSessions(info), before)
    await request(info, { op: 'kill', name: old })
    for (let i = 0; i < 100 && (await listSessions(info)).length > 1; i++) await wait(30)
    const truncated = original.replace(id, id.slice(0, 8))
    writeFileSync(state, truncated)
    run('invalid')
    assert.equal(readFileSync(state, 'utf8'), truncated)
    assert.deepEqual(
      await listSessions(info),
      before.filter((s) => s.name === current)
    )
    writeFileSync(state, original)
    for (const mode of ['silent', 'draft']) {
      run(mode)
      const sessions = await listSessions(info)
      assert.equal(sessions.length, 1)
      assert.equal(sessions[0].pid, before.find((s) => s.name === current)!.pid)
    }
    const saved = JSON.parse(original)
    saved.agents.push({ id: cold, workspaceId: 'w', kindId: 'codex', cwd: root, createdAt: 2 })
    writeFileSync(state, JSON.stringify(saved))
    writeFileSync(info + '.' + cold + '.resume', randomUUID())
    writeFileSync(
      shell,
      `#!/bin/sh
case "$2" in
  "codex --no-daemon resume "*)
    vide share state.json && vide unshare && printf %s "$VIDE_BROWSER_INFO" > resumed-profile
    exec /bin/cat ;;
  *) exec /bin/sh "$@" ;;
esac
`,
      { mode: 0o755 }
    )
    run('resume')
    const profile = join(root, 'browser-control.json')
    assert.equal(readFileSync(join(root, 'resumed-profile'), 'utf8'), profile)
    assert.ok(!existsSync(profile))
    mkdirSync(profile)
    run('control-failure')
    console.log(
      'Verified startup guards, missing checkout refusal, reattachment, reload scrollback, Settings scrolling and conflicts, quit warnings, cold resume and browser startup failure'
    )
  } finally {
    for (const name of [old, current, 'vide-' + cold]) await request(info, { op: 'kill', name }).catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
}

function launch() {
  const { app, dialog, ipcMain } = require('electron') as typeof import('electron')
  process.on('unhandledRejection', (error) => {
    console.error(error)
    app.exit(1)
  })
  const root = process.env.VIDE_TEST_PROFILE!
  const mode = process.env.VIDE_TEST_MODE!
  assert.equal(homedir(), root)
  app.setPath('userData', root)
  app.getAppPath = () => process.cwd()
  const done = () => writeFileSync(join(root, mode), 'ok')
  dialog.showErrorBox = (_title, message) => {
    if (mode === 'control-failure') {
      assert.match(message, /browser-control\.json/)
      return done()
    }
    assert.ok(mode === 'blocked' || mode === 'invalid', message)
    assert.match(message, mode === 'blocked' ? /Older Vide terminals/ : /Invalid or unsupported workspace state/)
    done()
  }
  let warnings = 0
  dialog.showMessageBox = async () => {
    warnings++
    return { response: 0, checkboxChecked: false }
  }
  app.once('browser-window-created', (_, win) => {
    assert.notEqual(mode, 'blocked')
    assert.notEqual(mode, 'invalid')
    win.webContents.once('did-finish-load', async () => {
      const run = (source: string) => win.webContents.executeJavaScript(source)
      for (let i = 0; i < 100 && !existsSync(join(root, 'attached-' + mode)); i++) {
        await wait(50)
        await run("window.vide.ptyInput('" + process.env.VIDE_TEST_ID + "','echo ok > attached-" + mode + "\\r')")
      }
      assert.ok(existsSync(join(root, 'attached-' + mode)))
      await assert.rejects(
        run("window.vide.terminalSpawn({workspaceId:'missing',kindId:'shell'})"),
        /Workspace directory/
      )
      assert.equal(await run('window.vide.stateLoad().then(s=>s.agents.length)'), mode === 'resume' ? 2 : 1)
      if (mode === 'silent') {
        const agentId = process.env.VIDE_TEST_ID!
        const marker = 'replay-' + randomUUID()
        const checkScreen = async () => {
          const id = randomUUID()
          let found = false
          const onSnapshot = (_: Electron.IpcMainEvent, reply: { id: string; snapshot?: { lines: string[] } }) => {
            if (reply.id !== id || !reply.snapshot) return
            const { lines } = reply.snapshot
            const first = lines.indexOf(marker)
            if (first >= 0 && lines.indexOf('end-' + marker) - first >= 150) found = true
          }
          ipcMain.on('chat:terminalResult', onSnapshot)
          try {
            for (let i = 0; i < 80 && !found; i++) {
              win.webContents.send('chat:readTerminal', { id, agentId })
              await wait(50)
            }
            assert.ok(found, 'Missing terminal scrollback')
          } finally {
            ipcMain.off('chat:terminalResult', onSnapshot)
          }
        }
        const command = `echo ${marker}; i=0; while [ $i -lt 150 ]; do echo $i; i=$((i+1)); done; echo end-${marker}\r`
        await run(`window.vide.ptyInput('${agentId}', ${JSON.stringify(command)})`)
        await checkScreen()
        const loaded = once(win.webContents, 'did-finish-load')
        win.webContents.reload()
        await loaded
        await checkScreen()
        win.setContentSize(1000, 600)
        await run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Settings').click()`)
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        const settingsPosition = () =>
          run(`(() => {
            const panel = document.querySelector('.sheet-panel')
            const command = [...panel.querySelectorAll('input')].at(-1)
            const save = [...panel.querySelectorAll('button')].find(b => b.textContent === 'Save')
            return { command: command.getBoundingClientRect().bottom, save: save.getBoundingClientRect().top }
          })()`)
        const beforeScroll = await settingsPosition()
        assert.ok(beforeScroll.command > beforeScroll.save)
        let afterScroll = beforeScroll
        for (let i = 0; i < 40 && afterScroll.command >= afterScroll.save; i++) {
          win.webContents.sendInputEvent({ type: 'mouseWheel', x: 500, y: 300, deltaY: -350, deltaX: 0 })
          await wait(50)
          afterScroll = await settingsPosition()
        }
        assert.equal(afterScroll.save, beforeScroll.save)
        assert.ok(afterScroll.command < afterScroll.save, 'Cannot scroll to the last provider command in Settings')
        const initial = await run('window.vide.configGet()')
        const save = (edit: unknown) =>
          run(`window.vide.configSave(${JSON.stringify(edit)}, ${JSON.stringify(initial)})`)
        const updated = await save({ ...initial, hideClaudeInputBox: true })
        assert.equal(updated.hideClaudeInputBox, true)
        await assert.rejects(save(initial), /changed elsewhere/)
        assert.equal(await run('window.vide.configReload().then(s => s.hideClaudeInputBox)'), true)
        const file = join(root, 'config.json')
        const edited = JSON.stringify({ ...updated, hideClaudeInputBox: false })
        writeFileSync(file, edited)
        await assert.rejects(
          run(`window.vide.configSave(${JSON.stringify(initial)}, ${JSON.stringify(updated)})`),
          /changed on disk/
        )
        assert.equal(readFileSync(file, 'utf8'), edited)
      }
      if (mode === 'resume') {
        for (let i = 0; i < 80 && !existsSync(join(root, 'resumed-profile')); i++) await wait(50)
        assert.ok(existsSync(join(root, 'resumed-profile')), 'Resumed terminal could not run vide share and unshare')
      }
      if (mode === 'draft') await run('window.machines.drafts(true)')
      win.once('closed', () => {
        assert.equal(warnings, mode === 'draft' ? 1 : 0)
        done()
      })
      win.close()
    })
  })
  require(join(process.cwd(), 'out/main/index.js'))
}

if (process.versions.electron) launch()
else void smoke()
