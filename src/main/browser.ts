import { app, BrowserWindow, BaseWindow, WebContentsView, session } from 'electron'
import { EventEmitter } from 'events'
import { isMacPlatform, matchAppBrowserShortcut, matchAppChord } from '../shared/platform-shortcuts'
import { randomUUID } from 'crypto'
import { readFileSync, writeFileSync, renameSync } from 'fs'
import { join } from 'path'
import type { BrowserTab, BrowserLayout, BrowserSnapshot, Workspace } from '../shared/types'
import { loadState } from './state'
import { browserPartition, browserUrl, chromeHeaders, chromeUserAgent, deadline } from './browser-policy'
import { parseViewport, snapshot, type PageOutline } from './browser-agent'
import { BrowserDebugger } from './browser-debugger'
import { BrowserDownloads } from './browser-downloads'
import { interact, outlineText, parseRun, type Step } from './browser-steps'
import { isDevelopmentRuntime, runtimeStateFile } from './runtime'

interface Tab {
  id: string
  workspaceId: string
  projectId: string
  openerId?: string
  url: string
  title: string
  error: string | null
  view?: WebContentsView
  wc?: Electron.WebContents
  presented?: boolean
  recovering?: boolean
  logs: { level: string; message: string; timestamp: number }[]
  used: number
  busy: number
  outline?: PageOutline
  debugger?: BrowserDebugger
  running?: boolean
  navigation?: number
  requests?: { method: string; url: string; status: number | string; type: string; timestamp: number }[]
  viewport?: { width: number; height: number } | null
}

export class BrowserManager {
  readonly events = new EventEmitter()
  readonly downloads = new BrowserDownloads((workspaceId, items) => {
    if (!this.stopped && !this.win.isDestroyed() && !this.win.webContents.isDestroyed())
      this.win.webContents.send('browser:downloads', { workspaceId, items })
  })
  private tabs = new Map<string, Tab>()
  private active = new Map<string, string>()
  private layout: BrowserLayout | null = null
  private saveTimer?: ReturnType<typeof setTimeout>
  private stopped = false
  private background: BaseWindow
  constructor(private win: BrowserWindow) {
    // Background pages need a native viewport, but must never be attached over
    // the app renderer. A permanently hidden host provides that viewport.
    this.background = this.createBackground()
  }
  private createBackground(): BaseWindow {
    return new BaseWindow({ show: false, width: 1600, height: 1200, focusable: false, skipTaskbar: true })
  }
  private backgroundHost(): BaseWindow {
    if (this.background.isDestroyed()) {
      this.background = this.createBackground()
      for (const t of this.tabs.values()) if (!t.presented) t.presented = undefined
    }
    return this.background
  }

  async restore(): Promise<void> {
    const { workspaces } = await loadState()
    try {
      const saved = JSON.parse(readFileSync(this.file(), 'utf8'))
      for (const t of Array.isArray(saved.tabs) ? saved.tabs.slice(0, 100) : []) {
        const w = workspaces.find((w) => w.id === t.workspaceId)
        if (!w || typeof t.id !== 'string' || typeof t.url !== 'string') continue
        try {
          this.tabs.set(t.id, {
            id: t.id,
            workspaceId: w.id,
            projectId: w.projectId,
            url: browserUrl(t.url),
            title: String(t.title ?? ''),
            error: null,
            logs: [],
            used: 0,
            busy: 0,
            viewport: t.viewport ?? null
          })
        } catch {}
      }
      for (const t of this.tabs.values()) {
        if (saved.active?.[t.workspaceId] === t.id || !this.active.has(t.workspaceId))
          this.active.set(t.workspaceId, t.id)
      }
    } catch {}
  }

  private file(): string {
    return join(app.getPath('userData'), runtimeStateFile('browser-tabs'))
  }
  private persist(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.flush(), 200)
  }
  private flush(): void {
    const file = this.file()
    try {
      writeFileSync(
        `${file}.tmp`,
        JSON.stringify({
          tabs: [...this.tabs.values()].map(({ id, workspaceId, url, title, viewport }) => ({
            id,
            workspaceId,
            url,
            title,
            viewport
          })),
          active: Object.fromEntries(this.active)
        }),
        { mode: 0o600 }
      )
      renameSync(`${file}.tmp`, file)
    } catch (error) {
      console.error('[browser] save failed', error)
    }
  }
  workspaceIds(): string[] {
    return Array.from(this.tabs.values(), (tab) => tab.workspaceId)
  }
  snapshot(): BrowserSnapshot {
    return {
      tabs: [...this.tabs.values()].map((t): BrowserTab => {
        const wc = this.contents(t)
        return {
          id: t.id,
          workspaceId: t.workspaceId,
          url: t.url,
          title: t.title,
          error: t.error,
          loading: wc?.isLoading() ?? false,
          canGoBack: wc?.navigationHistory.canGoBack() ?? false,
          canGoForward: wc?.navigationHistory.canGoForward() ?? false,
          viewport: t.viewport ?? null
        }
      }),
      active: Object.fromEntries(this.active)
    }
  }
  private contents(t: Tab): Electron.WebContents | undefined {
    // Keep the WebContents reference separately: even reading webContents on a
    // destroyed native view can throw before its destroyed handler has run.
    return t.wc && !t.wc.isDestroyed() ? t.wc : undefined
  }
  private emit(): void {
    if (!this.stopped && !this.win.isDestroyed() && !this.win.webContents.isDestroyed())
      this.win.webContents.send('browser:state', this.snapshot())
    this.persist()
  }
  private tab(workspaceId: string, id: string): Tab {
    const t = this.tabs.get(id)
    if (!t || t.workspaceId !== workspaceId) throw new Error('Browser tab not found in workspace')
    return t
  }
  async workspace(id: string): Promise<Workspace> {
    const w = (await loadState()).workspaces.find((w) => w.id === id)
    if (!w) throw new Error('Workspace not found')
    return w
  }
  async open(workspaceId: string, url = 'about:blank'): Promise<BrowserTab> {
    const normalized = browserUrl(url)
    const w = await this.workspace(workspaceId)
    if (this.stopped || this.win.isDestroyed()) throw new Error('Browser is shutting down')
    if (this.tabs.size >= 100) throw new Error('Close a browser tab before opening more (limit 100)')
    const t: Tab = {
      id: randomUUID(),
      workspaceId,
      projectId: w.projectId,
      url: normalized,
      title: '',
      error: null,
      logs: [],
      used: Date.now(),
      busy: 0
    }
    const previous = this.active.get(workspaceId)
    this.tabs.set(t.id, t)
    this.active.set(workspaceId, t.id)
    try {
      this.materialize(t)
      this.applyLayout()
      this.emit()
      return this.snapshot().tabs.find((x) => x.id === t.id)!
    } catch (error) {
      this.tabs.delete(t.id)
      if (previous) this.active.set(workspaceId, previous)
      else this.active.delete(workspaceId)
      this.disposeView(t)
      this.emit()
      throw error
    }
  }
  private materialize(t: Tab): WebContentsView {
    t.used = Date.now()
    if (this.stopped || this.win.isDestroyed()) throw new Error('Browser is shutting down')
    if (t.view) {
      if (!this.contents(t)) throw new Error('Browser tab is closing; list tabs and reopen its URL')
      return t.view
    }
    const partition = browserPartition(t.projectId, isDevelopmentRuntime())
    const ses = session.fromPartition(partition)
    this.prepareSession(ses, partition)
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    this.attachView(t, view)
    void view.webContents.loadURL(t.url).catch(() => {})
    return view
  }
  private attachView(t: Tab, view: WebContentsView): void {
    t.view = view
    const wc = view.webContents
    t.wc = wc
    t.presented = false
    view.setBounds({ x: 0, y: 0, width: t.viewport?.width ?? 1200, height: t.viewport?.height ?? 800 })
    view.setVisible(false)
    this.backgroundHost().contentView.addChildView(view)
    view.setVisible(true)
    const guard = (e: Electron.Event, url: string): void => {
      try {
        browserUrl(url, wc.getURL())
      } catch {
        e.preventDefault()
      }
    }
    wc.on('will-navigate', guard)
    wc.on('will-redirect', guard)
    wc.setWindowOpenHandler(({ url }) => {
      try {
        browserUrl(url, wc.getURL())
      } catch {
        return { action: 'deny' }
      }
      if (this.stopped || this.tabs.size >= 100) return { action: 'deny' }
      return {
        action: 'allow',
        outlivesOpener: true,
        createWindow: (options) => {
          // Use Electron's supplied options: they carry the original popup
          // contents and inherited preferences, including its opener/session.
          const popupView = new WebContentsView(options)
          const popup: Tab = {
            id: randomUUID(),
            workspaceId: t.workspaceId,
            projectId: t.projectId,
            openerId: t.id,
            url,
            title: '',
            error: null,
            logs: [],
            used: Date.now(),
            busy: 0
          }
          this.tabs.set(popup.id, popup)
          this.active.set(t.workspaceId, popup.id)
          this.attachView(popup, popupView)
          this.events.emit('popup', { workspaceId: t.workspaceId, tabId: popup.id, openerId: t.id })
          this.applyLayout()
          this.emit()
          // Electron performs the original navigation, including POST bodies.
          return popupView.webContents
        }
      }
    })
    wc.once('destroyed', () => {
      if (t.view !== view) return
      t.view = undefined
      t.wc = undefined
      if (this.tabs.has(t.id) && !this.stopped) this.close(t.workspaceId, t.id)
    })
    wc.on('before-input-event', (event, input) => {
      if (this.stopped || this.win.isDestroyed() || input.type !== 'keyDown') return
      const key = {
        key: input.key,
        code: input.code,
        meta: input.meta,
        ctrl: input.control,
        shift: input.shift,
        alt: input.alt
      }
      const isMac = isMacPlatform(process.platform)
      const chord = matchAppBrowserShortcut(key, isMac) ?? matchAppChord(key, isMac)
      if (chord) {
        event.preventDefault()
        this.win.webContents.focus()
        this.win.webContents.send('browser:shortcut', chord)
      }
    })
    const update = (): void => {
      if (t.wc !== wc || wc.isDestroyed()) return
      t.url = wc.getURL() || t.url
      t.title = wc.getTitle()
      this.emit()
    }
    for (const event of ['did-navigate', 'did-navigate-in-page', 'did-stop-loading', 'page-title-updated'] as const)
      wc.on(event as 'did-navigate', update)
    const invalidate = (): void => {
      if (t.wc !== wc) return
      t.outline = undefined
      t.navigation = (t.navigation ?? 0) + 1
    }
    wc.on('did-start-navigation', (event) => {
      if (event.isMainFrame) invalidate()
    })
    wc.on('did-navigate', invalidate)
    wc.on('did-navigate-in-page', (_event, _url, main) => {
      if (main) invalidate()
    })
    wc.on('render-process-gone', invalidate)
    wc.on('did-start-loading', () => {
      t.error = null
      this.emit()
    })
    wc.on('did-fail-load', (_event, code, description, _url, mainFrame) => {
      if (mainFrame && code !== -3) {
        t.error = description
        this.emit()
      }
    })
    wc.on('render-process-gone', (_event, details) => {
      t.error = `Page stopped: ${details.reason}. Reload to recover.`
      this.emit()
    })
    wc.on('console-message', (event) => {
      t.logs.push({ level: event.level, message: event.message.slice(0, 16_000), timestamp: Date.now() })
      if (t.logs.length > 200) t.logs.shift()
    })
  }
  setLayout(layout: BrowserLayout): void {
    if (layout.workspaceId && !this.tabs.has(this.active.get(layout.workspaceId) ?? '')) layout.visible = false
    this.layout = layout
    this.applyLayout()
  }
  private applyLayout(): void {
    if (this.stopped || this.win.isDestroyed()) return
    const l = this.layout
    const [width, height] = this.win.getContentSize()
    for (const t of this.tabs.values()) {
      // Debugger detach can release its lease before the destroyed handler
      // removes a closing popup. Never recreate or lay out that native view.
      if (t.recovering || (t.view && !this.contents(t))) continue
      const shown = !!l?.visible && l.workspaceId === t.workspaceId && this.active.get(t.workspaceId) === t.id
      const view = shown ? this.materialize(t) : t.view
      if (!view) continue
      if (shown && l) {
        const paneWidth = t.viewport ? Math.min(t.viewport.width, l.width) : l.width
        const x = Math.max(0, Math.min(width - 1, Math.round(l.x + (l.width - paneWidth) / 2)))
        const y = Math.max(0, Math.min(height - 1, Math.round(l.y)))
        view.setBounds({
          x,
          y,
          width: Math.max(1, Math.min(width - x, Math.round(paneWidth))),
          height: Math.max(
            1,
            Math.min(height - y, Math.round(t.viewport ? Math.min(t.viewport.height, l.height) : l.height))
          )
        })
      } else if (!shown && t.viewport && t.presented) view.setBounds({ x: 0, y: 0, ...t.viewport })
      // Agent leases affect eviction, never presentation. Only user panel
      // changes transfer pages between the visible and hidden hosts.
      if (shown !== t.presented || (!shown && this.background.isDestroyed())) {
        if (shown) this.win.contentView.addChildView(view)
        else this.backgroundHost().contentView.addChildView(view)
        t.presented = shown
      }
    }
    // Recreating either end of an opener relationship would break login flows.
    const related = new Set([...this.tabs.values()].flatMap((t) => (t.openerId ? [t.id, t.openerId] : [])))
    const hidden = [...this.tabs.values()]
      .filter(
        (t) =>
          t.view &&
          !t.busy &&
          !related.has(t.id) &&
          !(l?.visible && l.workspaceId === t.workspaceId && this.active.get(t.workspaceId) === t.id)
      )
      .sort((a, b) => b.used - a.used)
    for (const t of hidden.slice(3)) this.disposeView(t)
  }
  private disposeView(t: Tab): void {
    t.outline = undefined
    t.debugger?.close()
    t.debugger = undefined
    if (!t.view) return
    const view = t.view
    const wc = this.contents(t)
    t.view = undefined
    t.wc = undefined
    t.presented = false
    // Native teardown can precede the destroyed event (e.g. debugger detach).
    // Do not pass a dead view back into Electron while cleaning up.
    if (!wc) return
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
    if (!this.background.isDestroyed()) this.background.contentView.removeChildView(view)
    wc.close({ waitForBeforeUnload: false })
  }
  private recover(workspaceId: string, id: string): BrowserSnapshot {
    if (this.stopped || this.win.isDestroyed()) throw new Error('Browser is shutting down')
    const t = this.tab(workspaceId, id)
    t.recovering = true
    try {
      this.disposeView(t)
      // Existing CDP sessions belong to the old native page. Disconnect them
      // before rebuilding, including sessions released during native teardown.
      this.events.emit('tab-closed', { workspaceId, tabId: id })
      t.error = null
    } finally {
      t.recovering = false
    }
    this.materialize(t)
    this.applyLayout()
    this.emit()
    return this.snapshot()
  }
  select(workspaceId: string, id: string): void {
    this.tab(workspaceId, id)
    this.active.set(workspaceId, id)
    this.applyLayout()
    this.emit()
  }
  close(workspaceId: string, id: string): void {
    const t = this.tab(workspaceId, id)
    this.tabs.delete(id)
    this.events.emit('tab-closed', { workspaceId, tabId: id })
    this.disposeView(t)
    if (this.active.get(workspaceId) === id) {
      const next =
        (t.openerId ? this.tabs.get(t.openerId) : undefined) ??
        [...this.tabs.values()].find((t) => t.workspaceId === workspaceId)
      if (next) this.active.set(workspaceId, next.id)
      else this.active.delete(workspaceId)
    }
    this.applyLayout()
    this.emit()
  }
  popupFamily(workspaceId: string, rootId: string): { tabId: string; openerId?: string }[] {
    this.tab(workspaceId, rootId)
    const family = [{ tabId: rootId, openerId: undefined } as { tabId: string; openerId?: string }]
    const ids = new Set([rootId])
    for (const item of family) {
      for (const t of this.tabs.values()) {
        if (t.workspaceId === workspaceId && t.openerId === item.tabId && !ids.has(t.id)) {
          family.push({ tabId: t.id, openerId: item.tabId })
          ids.add(t.id)
        }
      }
    }
    return family
  }
  removeWorkspace(workspaceId: string): void {
    for (const t of [...this.tabs.values()]) if (t.workspaceId === workspaceId) this.close(workspaceId, t.id)
    this.downloads.removeWorkspace(workspaceId)
  }
  acquire(workspaceId: string, id: string): { wc: Electron.WebContents; release: () => void } {
    const t = this.tab(workspaceId, id)
    t.busy++
    let wc: Electron.WebContents
    try {
      this.materialize(t)
      wc = this.contents(t)!
      this.applyLayout()
    } catch (err) {
      t.busy--
      throw err
    }
    let released = false
    return {
      wc,
      release: () => {
        if (!released) {
          released = true
          t.busy--
          this.applyLayout()
        }
      }
    }
  }
  acquireDebugger(workspaceId: string, id: string) {
    const t = this.tab(workspaceId, id)
    if (t.running) throw new Error('Browser command in progress')
    t.debugger?.close()
    return this.acquire(workspaceId, id)
  }
  private watched = new Map<string, Electron.Session>()
  private onDownload = (event: Electron.Event, item: Electron.DownloadItem, wc: Electron.WebContents): void => {
    // Worktrees of a project share a session. Attribute each download by its initiating view.
    const tab = wc && [...this.tabs.values()].find((t) => t.wc === wc)
    if (!tab) return event.preventDefault()
    try {
      this.downloads.start(tab.workspaceId, tab.id, item)
    } catch (error) {
      event.preventDefault()
      console.error('[browser] could not start download', error)
    }
  }
  private prepareSession(ses: Electron.Session, partition: string): void {
    if (this.watched.has(partition)) return
    this.watched.set(partition, ses)
    ses.on('will-download', this.onDownload)
    ses.setUserAgent(chromeUserAgent(ses.getUserAgent()))
    ses.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '../preload/browser-tab.js') })
    ses.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, callback) =>
      callback({ requestHeaders: chromeHeaders(url, requestHeaders, process.versions.chrome, process.platform) })
    )
    const record = (
      details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails,
      status: number | string
    ): void => {
      const t = [...this.tabs.values()].find((t) => t.wc && !t.wc.isDestroyed() && t.wc.id === details.webContentsId)
      if (!t) return
      const requests = (t.requests ??= [])
      requests.push({
        method: details.method,
        url: details.url.slice(0, 500),
        status,
        type: details.resourceType,
        timestamp: Math.round(details.timestamp)
      })
      if (requests.length > 300) requests.shift()
    }
    ses.webRequest.onCompleted((details) => record(details, details.statusCode))
    ses.webRequest.onErrorOccurred((details) => record(details, details.error))
  }
  private async waitForText(wc: Electron.WebContents, text: string): Promise<void> {
    const until = Date.now() + 15_000
    let interval = 25
    while (Date.now() < until) {
      if (await deadline(wc.executeJavaScript(`Boolean(document.body?.innerText.includes(${JSON.stringify(text)}))`)))
        return
      await new Promise((resolve) => setTimeout(resolve, interval))
      interval = Math.min(interval * 2, 250)
    }
    throw new Error(`Timed out waiting for text: ${text}`)
  }
  private setViewport(t: Tab, value?: string): void {
    t.viewport = parseViewport(value)
    if (t.view && !t.presented && this.contents(t))
      t.view.setBounds({ x: 0, y: 0, width: t.viewport?.width ?? 1200, height: t.viewport?.height ?? 800 })
    this.applyLayout()
    this.emit()
  }
  private async automate(t: Tab, wc: Electron.WebContents, steps: Step[], since?: string): Promise<string> {
    if (t.running) throw new Error('Browser command in progress on this tab')
    t.running = true
    const client = (t.debugger ??= new BrowserDebugger(wc))
    const navigation = t.navigation
    let completed = 0
    try {
      await client.connect()
      for (const step of steps) {
        if (t.wc !== wc || wc.isDestroyed()) throw new Error('Browser tab closed or recovered')
        if (step.action === 'wait') {
          if (!step.value) throw new Error('wait requires text')
          await this.waitForText(wc, step.value)
        } else {
          if (navigation !== t.navigation) throw new Error('Page navigated; run snapshot before acting again')
          await interact(client, t.outline, step)
        }
        completed++
      }
      if (wc.isLoadingMainFrame()) await deadline(wc.executeJavaScript('true'))
      const generation = t.navigation
      const page = await snapshot(client)
      if (generation !== t.navigation || t.wc !== wc)
        throw new Error('Page navigated during capture; run snapshot again')
      const text = outlineText(page, t.outline, since)
      t.outline = page
      return `Page: ${wc.getTitle()} (${wc.getURL()})\n${text}`
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const action = steps[completed]?.action ?? 'snapshot'
      throw new Error(
        `Step ${completed + 1} (${action}) failed after ${completed} completed: ${message}. Check the page before retrying.`
      )
    } finally {
      client.idle()
      t.running = false
    }
  }
  async command(workspaceId: string, id: string, action: string, value?: string, since?: string): Promise<unknown> {
    if (action === 'recover') return this.recover(workspaceId, id)
    if (action === 'viewport') {
      this.setViewport(this.tab(workspaceId, id), value)
      return this.snapshot()
    }
    const url = action === 'navigate' ? browserUrl(value ?? '') : undefined
    const lease = this.acquire(workspaceId, id)
    try {
      const wc = lease.wc
      switch (action) {
        case 'navigate':
          await deadline(wc.loadURL(url!))
          break
        case 'back':
          if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
          break
        case 'forward':
          if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
          break
        case 'reload':
          wc.reload()
          break
        case 'devtools': {
          const tab = this.tab(workspaceId, id)
          if (tab.running) throw new Error('Browser command in progress')
          tab.debugger?.close()
          wc.openDevTools({ mode: 'detach' })
          break
        }
        case 'eval':
          return await deadline(wc.executeJavaScript(value ?? 'document.title'))
        case 'screenshot':
          return {
            base64: (await deadline(wc.capturePage(undefined, { stayHidden: true, stayAwake: true })))
              .toPNG()
              .toString('base64')
          }
        case 'console':
          return this.tab(workspaceId, id).logs
        case 'run':
        case 'snapshot':
        case 'click':
        case 'hover':
        case 'fill':
        case 'upload':
        case 'scroll':
        case 'type':
        case 'press':
        case 'wait': {
          const tab = this.tab(workspaceId, id)
          const steps =
            action === 'run'
              ? parseRun(value ?? '', tab.outline)
              : action === 'snapshot'
                ? []
                : [{ action, value: value ?? '' }]
          return await this.automate(tab, wc, steps, since)
        }
        case 'network': {
          const requests = this.tab(workspaceId, id).requests ?? []
          return requests.filter((r) => !value || r.url.includes(value)).slice(-100)
        }
        default:
          throw new Error('Unknown browser action')
      }
      return this.snapshot()
    } finally {
      lease.release()
    }
  }
  stop(): void {
    this.stopped = true
    for (const ses of this.watched.values()) ses.off('will-download', this.onDownload)
    this.watched.clear()
    this.downloads.stop()
    clearTimeout(this.saveTimer)
    this.flush()
    for (const t of this.tabs.values()) this.disposeView(t)
    if (!this.background.isDestroyed()) this.background.destroy()
    clearTimeout(this.saveTimer)
  }
}

let manager: BrowserManager | undefined
export function initBrowser(win: BrowserWindow): BrowserManager {
  manager = new BrowserManager(win)
  return manager
}
export function getBrowser(): BrowserManager {
  if (!manager) throw new Error('Desktop browser is not available')
  return manager
}
export function hasBrowserTabs(id: string): boolean {
  return manager?.workspaceIds().includes(id) ?? false
}
export function removeBrowserWorkspace(id: string): void {
  manager?.removeWorkspace(id)
}
