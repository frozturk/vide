import { writeReplay } from './terminalReplay'
import { runtime } from './runtime'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { fileLinkCandidates, opensInBrowser } from './fileLinks'
import { SearchAddon } from '@xterm/addon-search'
import { inputBoxRows } from './inputBox'
import '@xterm/xterm/css/xterm.css'
import { isMacPlatform, keyInput, matchAppChord, shortcutKey } from '../../shared/platform-shortcuts'
import { interaction, readyTerminal, useStore } from './store'

const MAC_LINE_EDIT: Record<string, string> = {
  Backspace: '\x15',
  Delete: '\x0b',
  ArrowLeft: '\x01',
  ArrowRight: '\x05'
}

interface TermEntry {
  term: Terminal
  fit: FitAddon
  search: SearchAddon
  webgl: WebglAddon | null
  observer: ResizeObserver | null
  container: HTMLElement | null
  lastOutputAt: number
  lastResizeAt: number
  hidesInputBox: boolean
}

export const terminals = new Map<string, TermEntry>()

export function ctrlOf(ch: string): string {
  if (ch === ' ' || ch === '@') return '\x00'
  if (ch === '?') return '\x7f'
  const code = ch.toUpperCase().charCodeAt(0)
  return code >= 64 && code <= 95 ? String.fromCharCode(code & 0x1f) : ch
}
const pending = new Map<string, (string | Uint8Array)[]>()

export function feedData(agentId: string, data: string | Uint8Array): void {
  const e = terminals.get(agentId)
  if (e) {
    e.lastOutputAt = Date.now()
    if (!runtime.local && data instanceof Uint8Array && data[0] === 0x1b && data[1] === 0x63) {
      writeReplay(e.term, data)
    } else e.term.write(data)
  } else {
    const q = pending.get(agentId) ?? []
    q.push(data)
    if (q.length > 500) q.shift()
    pending.set(agentId, q)
  }
}

const INPUT_RESERVE_ROWS = 3

const MOUSE_MODES: Record<number, number> = { 9: 1, 1000: 2, 1002: 3, 1003: 4 }
const MOUSE_TRACKING = ['none', 'x10', 'vt200', 'drag', 'any']

function lowersMouseTracking(term: Terminal, params: (number | number[])[]): boolean {
  const current = MOUSE_TRACKING.indexOf(term.modes.mouseTrackingMode)
  return params.length > 0 && params.every((p) => typeof p === 'number' && MOUSE_MODES[p] < current)
}

function hideInputBox(agentId: string): void {
  const e = terminals.get(agentId)
  const rowsEl = e?.term.element?.querySelector<HTMLElement>('.xterm-rows')
  if (!e || !e.container || !rowsEl) return
  const rows = [...rowsEl.children] as HTMLElement[]
  const rowHeight = rows.find((row) => row.style.display !== 'none')?.offsetHeight ?? 0
  if (!rowHeight) return
  const compact = useStore.getState().compact
  const top = compact ? `${-INPUT_RESERVE_ROWS * rowHeight}px` : ''
  if (e.container.style.top !== top) e.container.style.top = top
  const buf = e.term.buffer.active
  const lines = Array.from(
    { length: e.term.rows },
    (_, i) => buf.getLine(buf.viewportY + i)?.translateToString(true) ?? ''
  )
  const box = compact && buf.viewportY === buf.baseY ? inputBoxRows(lines) : null
  rows.forEach((row, i) => {
    row.style.display = box && i >= box[0] && i <= box[1] ? 'none' : ''
  })
  rowsEl.style.paddingTop = box ? `${(box[1] - box[0] + 1) * rowHeight}px` : ''
}

function terminalInput(agentId: string, data: string): void {
  const s = useStore.getState()
  // Local background terminals also send xterm protocol replies.
  if (runtime.local || readyTerminal(s, agentId)) return window.vide.ptyInput(agentId, data)
  // Only an opening view owns a buffer. Its sidebar status may still
  // describe the previous socket until the host replies.
  if (s.connection === 'online' && s.terminalView?.id === agentId) s.terminalView.deferInput?.(data)
}

export function createTerminal(agentId: string, kindId?: string): void {
  if (terminals.has(agentId)) return
  const term = new Terminal({
    allowProposedApi: true,
    fontSize: useStore.getState().compact ? 12 : 13,
    fontFamily: 'SF Mono, Menlo, monospace',
    scrollback: 5000,
    // Keep trackpad scrolling at xterm's baseline speed.
    scrollSensitivity: 1,
    macOptionClickForcesSelection: true,
    linkHandler: { activate: (event, uri) => openLink(agentId, uri, event) },
    theme: {
      background: '#09090b',
      foreground: '#d4d4d8',
      cursor: '#d4d4d8',
      selectionBackground: '#3f3f46'
    }
  })
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => lowersMouseTracking(term, params))
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  term.loadAddon(new WebLinksAddon((event, uri) => openLink(agentId, uri, event)))
  if (runtime.canOpenIde)
    term.registerLinkProvider({
      provideLinks: (y, callback) => {
        const cwd = useStore.getState().agents.find((a) => a.id === agentId)?.cwd
        const candidates = cwd
          ? fileLinkCandidates(term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '')
          : []
        if (!cwd || !candidates.length) return callback(undefined)
        window.vide
          .fileUrls(
            cwd,
            candidates.map((c) => c.path)
          )
          .then(
            (urls) =>
              callback(
                candidates.flatMap((c, i) => {
                  const url = urls[i]
                  return url
                    ? [
                        {
                          text: c.text,
                          range: { start: { x: c.start + 1, y }, end: { x: c.start + c.text.length, y } },
                          activate: (event: MouseEvent) => openFileLink(agentId, url, c.suffix, event)
                        }
                      ]
                    : []
                })
              ),
            () => callback(undefined)
          )
      }
    })
  const fit = new FitAddon()
  term.loadAddon(fit)
  const search = new SearchAddon()
  term.loadAddon(search)
  const s = useStore.getState()
  const hidesInputBox = !runtime.local && kindId === 'claude' && Boolean(s.config?.hideClaudeInputBox)
  if (hidesInputBox) term.onRender(() => hideInputBox(agentId))
  term.attachCustomKeyEventHandler((e) => {
    const isMac = isMacPlatform(navigator.platform)
    const shortcut = shortcutKey(keyInput(e), isMac)
    if (e.type === 'keydown' && e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      terminalInput(agentId, '\x1b\r')
      return false
    }
    if (e.type === 'keydown' && !isMac && shortcut?.key.toLowerCase() === 'c') {
      const selection = term.getSelection()
      if (selection) void navigator.clipboard?.writeText(selection)
      return false
    }
    if (e.type === 'keydown' && shortcut?.key.toLowerCase() === 'v' && runtime.local) {
      e.preventDefault()
      void window.vide.clipboardReadText().then((text) => {
        if (text && terminals.get(agentId)?.term === term) term.paste(text)
      })
      return false
    }
    if (e.type === 'keydown' && e.metaKey && !e.ctrlKey && !e.altKey) {
      const seq = MAC_LINE_EDIT[e.key]
      if (seq) {
        e.preventDefault()
        terminalInput(agentId, seq)
        return false
      }
    }
    if (e.type === 'keydown' && matchAppChord(keyInput(e), isMac)) {
      return false
    }
    return true
  })
  term.onData((d) => {
    const state = useStore.getState()
    if (state.ctrlArmed && readyTerminal(state, agentId) && d.length === 1) {
      useStore.setState({ ctrlArmed: false })
      d = ctrlOf(d)
    }
    terminalInput(agentId, d)
  })
  term.onResize(({ cols, rows }) => window.vide.ptyResize(agentId, cols, rows))
  const entry: TermEntry = {
    term,
    fit,
    search,
    webgl: null,
    observer: null,
    container: null,
    lastOutputAt: Date.now(),
    lastResizeAt: 0,
    hidesInputBox
  }
  terminals.set(agentId, entry)
  const q = pending.get(agentId)
  if (q) {
    pending.delete(agentId)
    for (const d of q) term.write(d)
  }
}

export function attachTerminal(agentId: string, container: HTMLElement): void {
  const e = terminals.get(agentId)
  if (!e || e.container) return
  e.container = container
  e.term.open(container)
  deferPausedSelectionRedraw(e.term)
  if (!runtime.local && touchDevice()) {
    e.term.textarea?.setAttribute('inputmode', 'none')
    installTouch(agentId, container)
  }
  const ro = new ResizeObserver(() => {
    requestAnimationFrame(() => fitIfVisible(agentId))
  })
  ro.observe(container)
  // Display scaling can resize the character grid without resizing its host.
  const screen = e.term.element?.querySelector<HTMLElement>('.xterm-screen')
  if (screen) {
    ro.observe(screen)
    // xterm activates links on the screen, then reports clicks to the PTY
    // from its parent. A mouse-aware CLI may open the same link externally.
    screen.addEventListener('mousedown', (event) => {
      if (
        event.button !== 0 ||
        e.term.modes.mouseTrackingMode === 'none' ||
        !screen.classList.contains('xterm-cursor-pointer')
      )
        return
      if (isMacPlatform(navigator.platform) ? event.altKey : event.shiftKey) return
      event.stopPropagation()
      event.preventDefault()
      e.term.focus()
    })
  }
  e.observer = ro
}

type SelectionPoint = [number, number] | undefined

interface RenderServiceInternals {
  _isPaused: boolean
  _needsFullRefresh: boolean
  _needsSelectionRefresh: boolean
  _selectionState: { start: SelectionPoint; end: SelectionPoint; columnSelectMode: boolean }
  handleSelectionChanged(start: SelectionPoint, end: SelectionPoint, columnSelectMode: boolean): void
}

function deferPausedSelectionRedraw(term: Terminal): void {
  const rs = (term as unknown as { _core?: { _renderService?: RenderServiceInternals } })._core?._renderService
  if (!rs || typeof rs.handleSelectionChanged !== 'function') return
  const handle = rs.handleSelectionChanged.bind(rs)
  rs.handleSelectionChanged = (start, end, columnSelectMode) => {
    if (!rs._isPaused) return handle(start, end, columnSelectMode)
    Object.assign(rs._selectionState, { start, end, columnSelectMode })
    rs._needsSelectionRefresh = true
    rs._needsFullRefresh = true
  }
}

const WHEEL_STEP = 18

function touchDevice(): boolean {
  return window.matchMedia('(pointer: coarse)').matches
}

function installTouch(agentId: string, container: HTMLElement): void {
  let lastY = 0
  let startX = 0
  let startY = 0
  let acc = 0
  let moved = false
  let velocity = 0
  let lastT = 0
  let raf = 0
  const cell = (x: number, y: number): [number, number] => {
    const e = terminals.get(agentId)
    const rect = container.getBoundingClientRect()
    if (!e) return [1, 1]
    const col = Math.max(1, Math.min(e.term.cols, Math.floor(((x - rect.left) / rect.width) * e.term.cols) + 1))
    const row = Math.max(1, Math.min(e.term.rows, Math.floor(((y - rect.top) / rect.height) * e.term.rows) + 1))
    return [col, row]
  }
  const wheel = (dy: number): void => {
    acc += dy
    const [col, row] = cell(startX, startY)
    while (Math.abs(acc) >= WHEEL_STEP) {
      const up = acc > 0
      acc -= up ? WHEEL_STEP : -WHEEL_STEP
      if (readyTerminal(useStore.getState(), agentId))
        window.vide.ptyInput(agentId, `\x1b[<${up ? 64 : 65};${col};${row}M`)
    }
  }
  container.addEventListener(
    'touchstart',
    (ev) => {
      cancelAnimationFrame(raf)
      const t = ev.touches[0]
      startX = t.clientX
      startY = lastY = t.clientY
      lastT = performance.now()
      acc = 0
      velocity = 0
      moved = false
    },
    { passive: true, capture: true }
  )
  container.addEventListener(
    'touchmove',
    (ev) => {
      const t = ev.touches[0]
      const dy = t.clientY - lastY
      if (!moved && Math.abs(t.clientY - startY) < 8) return
      moved = true
      ev.preventDefault()
      ev.stopPropagation()
      const now = performance.now()
      velocity = dy / Math.max(1, now - lastT)
      lastT = now
      lastY = t.clientY
      wheel(dy)
    },
    { passive: false, capture: true }
  )
  container.addEventListener(
    'touchend',
    (ev) => {
      if (!moved) return
      ev.preventDefault()
      ev.stopPropagation()
      let v = velocity * 16
      const glide = (): void => {
        if (Math.abs(v) < 0.6) return
        wheel(v)
        v *= 0.92
        raf = requestAnimationFrame(glide)
      }
      raf = requestAnimationFrame(glide)
    },
    { passive: false, capture: true }
  )
}

export function refit(agentId: string): void {
  const e = terminals.get(agentId)
  if (e) window.vide.ptyResize(agentId, e.term.cols, e.term.rows)
}

function fitIfVisible(agentId: string): void {
  const e = terminals.get(agentId)
  if (!e || !e.container) return
  const rect = e.container.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2) return
  try {
    e.fit.fit()
    e.lastResizeAt = Date.now()
  } catch {
    /* container in flux */
  }
}

function dropWebgl(e: TermEntry): void {
  if (!e.webgl) return
  const gl = e.webgl
  e.webgl = null
  e.term.element
    ?.querySelectorAll('canvas')
    .forEach((c) => c.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext())
  gl.dispose()
}

export function activateVisual(agentId: string): void {
  for (const [id, e] of terminals) {
    if (id !== agentId) dropWebgl(e)
  }
  requestAnimationFrame(() => {
    const s = useStore.getState()
    if (!s.machineActive || s.chatScope || s.selectedId !== agentId) return
    const e = terminals.get(agentId)
    if (!e) return
    if (!e.webgl && !e.hidesInputBox) {
      try {
        const gl = new WebglAddon()
        gl.onContextLoss(() => {
          if (e.webgl !== gl) return
          gl.dispose()
          e.webgl = null
          fitIfVisible(agentId)
        })
        e.term.loadAddon(gl)
        e.webgl = gl
      } catch {
        e.webgl = null
      }
    }
    // WebGL rounds cell widths differently from the DOM renderer.
    fitIfVisible(agentId)
    refit(agentId)
    if (!s.compact) focusTerminal(agentId)
  })
}

const SEARCH_DECORATIONS = {
  matchBackground: '#3f3f46',
  matchOverviewRuler: '#71717a',
  activeMatchBackground: '#78350f',
  activeMatchColorOverviewRuler: '#f59e0b'
}

export function findInTerminal(agentId: string, query: string, dir: 'next' | 'prev', incremental = false): void {
  const e = terminals.get(agentId)
  if (!e) return
  if (!query) {
    e.search.clearDecorations()
    return
  }
  const opts = { decorations: SEARCH_DECORATIONS, incremental }
  if (dir === 'next') e.search.findNext(query, opts)
  else e.search.findPrevious(query, opts)
}

export function clearTerminalSearch(agentId: string): void {
  terminals.get(agentId)?.search.clearDecorations()
}

export function onSearchResults(
  agentId: string,
  cb: (r: { resultIndex: number; resultCount: number }) => void
): () => void {
  const e = terminals.get(agentId)
  if (!e) return () => {}
  const d = e.search.onDidChangeResults(cb)
  return () => d.dispose()
}

export function focusTerminal(agentId: string | null): void {
  const s = useStore.getState()
  if (
    !agentId ||
    s.selectedId !== agentId ||
    !s.machineActive ||
    interaction(s) !== 'terminal' ||
    document.querySelector('dialog[open]')
  )
    return
  terminals.get(agentId)?.term.focus()
}

export function disposeTerminal(agentId: string): void {
  const e = terminals.get(agentId)
  terminals.delete(agentId)
  pending.delete(agentId)
  if (!e) return
  e.observer?.disconnect()
  dropWebgl(e)
  e.term.dispose()
}

function openFileLink(agentId: string, url: string, suffix: string, event: MouseEvent): void {
  if (opensInBrowser(url) || (event.metaKey && event.shiftKey)) openLink(agentId, url, event)
  else
    void window.vide
      .openFileInIde(url, suffix)
      .catch((error) => alert(`Could not open VS Code: ${error instanceof Error ? error.message : String(error)}`))
}

function openLink(agentId: string, uri: string, event: MouseEvent): void {
  const s = useStore.getState()
  const workspaceId = s.agents.find((a) => a.id === agentId)?.workspaceId
  if (
    !runtime.canBrowseWorkspace ||
    !workspaceId ||
    (event.metaKey && event.shiftKey) ||
    !/^(https?|file):\/\//i.test(uri)
  ) {
    void window.vide.openExternal(uri)
    return
  }
  const existing = s.browserTabs.find((t) => t.workspaceId === workspaceId && t.url === new URL(uri).href)
  const opened = existing
    ? window.vide.browserSelect(workspaceId, existing.id)
    : window.vide.browserOpen(workspaceId, uri)
  void opened.then(() => useStore.setState({ browserOpen: true }))
}
