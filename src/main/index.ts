import { BrowserWindow, Menu, app, dialog, powerMonitor, shell } from 'electron'
import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import type { MenuItemConstructorOptions } from 'electron'
import { forgetExitedMain } from './services/terminals'
import { getConfig } from './config'
import { chat, machineOverview, startChats, stopChats } from './chatRuntime'
import { wireIpc } from './ipc'
import {
  liveCount,
  detachAll,
  detachClient,
  beginShutdown,
  startTitlePoller,
  monitorTerminalExits,
  inspectSessions,
  reapOrphanSessions,
  sessionName,
  nativeBinary,
  resumeConversations
} from './pty'
import { installAgentHooks } from './agentHooks'
import { batchOutput, DESKTOP, registerClient } from './clients'
import { cancelScripts } from './lifecycle'
import { configureRemote } from './web'
import { restoreEnrollment, stopRelay } from './enrollment'
import { initBrowser } from './browser'
import { startBrowserControl } from './browser-control'
import { installBrowserSkills } from './browser-skills'
import { canReapSessions, loadState, updateTitles } from './state'
import { quitWarning } from './shutdown'
import { startMachines } from './machines'
import { defaultShell } from './platform'
import { TOOLBAR_HEIGHT } from '../shared/layout'

function probePath(shellPath: string): Promise<void> {
  if (process.platform === 'win32') return Promise.resolve()
  return new Promise((resolve) => {
    execFile(shellPath, ['-ilc', 'printf %s "$PATH"'], { timeout: 5000 }, (err, stdout) => {
      if (!err && stdout.trim()) process.env.PATH = stdout.trim()
      resolve()
    })
  })
}

function buildMenu(): Menu {
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'toggleDevTools' }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] }
  ]
  return Menu.buildFromTemplate(template)
}

let mainWindow: BrowserWindow | undefined
let confirmedQuit = false

function prepareToQuit(): void {
  confirmedQuit = true
  stopChats()
  cancelScripts()
  beginShutdown()
  detachAll()
}

async function createWindow(live: ReadonlySet<string>): Promise<void> {
  const cfg = getConfig()
  const shellPath = cfg.shell ?? defaultShell()
  await probePath(shellPath)
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#09090b',
    icon: join(app.getAppPath(), 'build', 'icon.png'),
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 12 } }
      : {}),
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { color: '#18181b', symbolColor: '#a1a1aa', height: TOOLBAR_HEIGHT }
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      backgroundThrottling: false
    }
  })
  mainWindow = win
  registerClient(
    DESKTOP,
    batchOutput((channel, payload) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload)
    })
  )
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument) return
    cancelScripts(DESKTOP)
    // A new renderer needs fresh screen snapshots from the existing shells.
    detachClient(DESKTOP)
  })
  const browser = initBrowser(win)
  let stopBrowserControl: (() => void) | undefined
  win.once('closed', () => {
    mainWindow = undefined
    stopBrowserControl?.()
    browser.stop()
  })
  await browser.restore()
  if (win.isDestroyed()) return
  stopBrowserControl = await startBrowserControl(browser)
  if (win.isDestroyed()) return stopBrowserControl()
  // Cold-started agents inherit this profile's browser endpoint at launch.
  await resumeConversations(loadState(), cfg.agentKinds, shellPath, live).catch((error) =>
    console.error('[vide/resume] Could not reach litemux', error)
  )
  if (win.isDestroyed()) return
  configureRemote(wireIpc(win))
  startChats()
  const hasDrafts = startMachines(win, machineOverview)
  void restoreEnrollment()
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  let confirming = false
  win.on('session-end', prepareToQuit)
  win.on('close', (e) => {
    if (confirmedQuit) return
    const detail = quitWarning(chat().shutdownSummary(), hasDrafts(), liveCount())
    if (!detail) return
    e.preventDefault()
    if (confirming) return
    confirming = true
    dialog
      .showMessageBox(win, {
        type: 'warning',
        buttons: ['Quit', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: 'Quit Vide?',
        detail
      })
      .then(({ response }) => {
        confirming = false
        if (response === 0) {
          prepareToQuit()
          win.close()
        }
      })
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    await win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

async function start() {
  if (process.platform === 'win32') app.setAppUserModelId('com.vide.app')
  const iconPath = join(app.getAppPath(), 'build/icon.png')
  if (!app.isPackaged && app.dock && existsSync(iconPath)) app.dock.setIcon(iconPath)
  Menu.setApplicationMenu(process.platform === 'win32' ? null : buildMenu())
  let live: Set<string>
  try {
    loadState()
    live = await inspectSessions()
    getConfig()
  } catch (error) {
    dialog.showErrorBox(
      'Vide could not start',
      String(error) + '\nYour state file and terminal sessions have been left untouched.'
    )
    app.quit()
    return
  }
  monitorTerminalExits(forgetExitedMain)
  startTitlePoller(updateTitles)
  powerMonitor.on('shutdown', prepareToQuit)
  installAgentHooks(nativeBinary('litemux'), nativeBinary('session-hook'))
  try {
    installBrowserSkills(app.getAppPath())
  } catch (error) {
    console.error('[vide/browser] Could not load bundled skill:', error)
  }
  // Resolve interrupted handoffs against inventory before restoring terminals.
  await chat().restore()
  const saved = loadState().agents
  const keep = new Set(saved.map((s) => sessionName(s.id)))
  if (canReapSessions()) await reapOrphanSessions(live, keep)
  await createWindow(live)
}

// The workspace inventory, terminal server and chat histories have one writer.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
  void app
    .whenReady()
    .then(start)
    .catch((error) => {
      dialog.showErrorBox('Vide could not start', String(error))
      app.quit()
    })
  app.on('will-quit', () => {
    stopRelay()
    prepareToQuit()
  })
  app.on('window-all-closed', () => app.quit())
}
