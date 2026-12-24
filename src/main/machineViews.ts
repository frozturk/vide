import { destination } from '../shared/contracts'
import { dialog, ipcMain, shell, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { join } from 'path'
import type { Destination, Machine } from '../shared/machines'
import type { MachineConnection } from './machineConnection'

interface Guest {
  view: WebContentsView
  wc: WebContents
  ready: boolean
}
const LOCAL = 'local'

// A view runs Vide's own bundled renderer with one fixed IPC destination.
// No remote page, script or relay asset is ever loaded into a desktop view.
export function machineViews(win: BrowserWindow, connections: Map<string, MachineConnection>) {
  const guests = new Map<string, Guest>()
  let active = LOCAL
  let next: Destination | undefined
  let stopped = false

  const owner = (sender: WebContents): string | undefined => {
    if (sender === win.webContents) return LOCAL
    for (const [id, guest] of guests) if (guest.wc === sender) return id
  }
  function publish(items: Machine[]) {
    if (stopped || win.isDestroyed()) return
    win.webContents.send('machines:changed', items)
    for (const guest of guests.values()) {
      if (!guest.wc.isDestroyed()) guest.wc.send('machines:changed', items)
    }
  }
  const bounds = () => {
    const [width, height] = win.getContentSize()
    return { x: 0, y: 0, width, height }
  }
  const activate = (target: Destination) => {
    const id = target.machine
    const guest = guests.get(id)
    if (id !== LOCAL && !guest?.ready) return
    next = undefined
    if (active !== id) {
      connections.get(active)?.send('pty:view', { agentId: null })
      const previous = guests.get(active)
      active = id
      if (previous) win.contentView.removeChildView(previous.view)
      if (guest) {
        win.contentView.addChildView(guest.view)
        guest.view.setBounds(bounds())
      }
    }
    const wc = guest?.wc ?? win.webContents
    win.webContents.send('machines:selected', target)
    for (const other of guests.values()) {
      if (other.ready && !other.wc.isDestroyed()) other.wc.send('machines:selected', target)
    }
    wc.focus()
  }
  const dispose = (id: string) => {
    if (next?.machine === id) next = undefined
    if (id === active && !stopped && !win.isDestroyed()) activate({ machine: LOCAL })
    const guest = guests.get(id)
    guests.delete(id)
    if (guest && !guest.wc.isDestroyed()) guest.wc.close()
  }
  function retain(ids: ReadonlySet<string>) {
    for (const id of guests.keys()) if (!ids.has(id)) dispose(id)
  }
  const select = async (target: Destination) => {
    const id = target.machine
    if (id !== LOCAL && connections.get(id)?.machine.status !== 'online') throw new Error('Machine offline')
    if (id === LOCAL || guests.get(id)?.ready) return activate(target)
    next = target
    if (guests.has(id)) return
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        additionalArguments: ['--vide-machine=' + id],
        partition: 'vide-client-' + id,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    // The view drops its webContents property before the destroyed event.
    const wc = view.webContents
    guests.set(id, { view, wc, ready: false })
    view.setBounds(bounds())
    wc.on('will-navigate', (event) => event.preventDefault())
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    wc.on('render-process-gone', () => {
      if (guests.get(id)?.view === view) dispose(id)
    })
    wc.once('destroyed', () => {
      if (guests.get(id)?.view === view) dispose(id)
    })
    try {
      if (process.env.ELECTRON_RENDERER_URL) await wc.loadURL(process.env.ELECTRON_RENDERER_URL)
      else await wc.loadFile(join(__dirname, '../renderer/index.html'))
    } catch {
      if (guests.get(id)?.view === view) dispose(id)
      throw new Error('Could not open the machine view')
    }
  }

  ipcMain.handle('machines:select', (e, target: unknown) => {
    const id = owner(e.sender)
    if (!id) throw new Error('Unknown machine view')
    // A second click or key release may already be queued when views switch.
    if (id !== active) return
    return select(destination.parse(target))
  })
  ipcMain.on('machines:ready', (e) => {
    const id = owner(e.sender)
    if (!id) return
    const guest = guests.get(id)
    if (guest) guest.ready = true
    if (next?.machine === id) activate(next)
    else if (guest && active === id && !next) activate({ machine: id })
  })
  ipcMain.on('machines:failed', (e) => {
    const id = owner(e.sender)
    if (!id || id === LOCAL) return
    if (next?.machine === id)
      void dialog.showMessageBox(win, {
        type: 'error',
        message: 'Could not open the remote machine.',
        detail: 'Check the connection and Vide version on the other computer, then try again.'
      })
    dispose(id)
  })
  // Electron can restore keyboard focus to the underlying page on window activation.
  win.webContents.on('focus', () => {
    const guest = guests.get(active)
    if (guest && !guest.wc.isDestroyed()) guest.wc.focus()
  })
  win.on('resize', () => guests.get(active)?.view.setBounds(bounds()))
  const reportVisible = () => {
    if (stopped || win.isDestroyed()) return
    const visible = win.isVisible() && !win.isMinimized()
    for (const wc of [win.webContents, ...Array.from(guests.values(), (guest) => guest.wc)])
      if (!wc.isDestroyed()) wc.send('window:visible', visible)
  }
  win.on('show', reportVisible)
  win.on('hide', reportVisible)
  win.on('minimize', reportVisible)
  win.on('restore', reportVisible)
  win.on('maximize', reportVisible)
  win.on('focus', reportVisible)

  function close() {
    stopped = true
    for (const id of guests.keys()) dispose(id)
  }
  function send(id: string, channel: string, payload: unknown) {
    const wc = guests.get(id)?.wc
    if (wc && !wc.isDestroyed()) wc.send(channel, payload)
  }
  return {
    owner,
    dispose,
    retain,
    publish,
    send,
    close,
    get active() {
      return active
    }
  }
}
