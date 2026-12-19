import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
  const run = (mode: string) => {
    const result = spawnSync(require('electron'), [__filename, '--user-data-dir=' + root], {
      env: {
        HOME: root,
        SHELL: '/bin/sh',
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
    console.log(
      'Verified upgrade and invalid-state guards, missing checkout refusal, terminal reattachment, silent quit and one draft warning'
    )
  } finally {
    for (const name of [old, current]) await request(info, { op: 'kill', name }).catch(() => {})
    rmSync(root, { recursive: true, force: true })
  }
}

function launch() {
  const { app, dialog } = require('electron') as typeof import('electron')
  const root = process.env.VIDE_TEST_PROFILE!
  const mode = process.env.VIDE_TEST_MODE!
  assert.equal(homedir(), root)
  app.setPath('userData', root)
  app.getAppPath = () => process.cwd()
  const done = () => writeFileSync(join(root, mode), 'ok')
  dialog.showErrorBox = (_title, message) => {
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
      assert.equal(await run('window.vide.stateLoad().then(s=>s.agents.length)'), 1)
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
