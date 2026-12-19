import { Terminal } from '@xterm/xterm'
import { writeReplay } from '../src/renderer/src/terminalReplay'

async function checkReplay() {
  const container = document.createElement('div')
  document.body.append(container)
  const term = new Terminal({ cols: 40, rows: 6 })
  try {
    term.open(container)
    const snapshot = new TextEncoder().encode('\x1bc' + Array.from({ length: 24 }, (_, i) => 'line ' + i).join('\r\n'))
    const replay = () => new Promise<void>((resolve) => writeReplay(term, snapshot, resolve))
    await replay()
    term.scrollLines(-8)
    const row = term.buffer.active.viewportY
    term.select(0, row, 4)
    await replay()
    if (row === term.buffer.active.baseY || term.buffer.active.viewportY !== row || term.getSelection() !== 'line')
      throw new Error('Terminal replay lost scroll position or selection')
  } finally {
    term.dispose()
    container.remove()
  }
}

// The fixture binds only to loopback. Keep the production viewer on wss.
if (location.hostname !== '127.0.0.1') throw new Error('Expected local signaling fixture')
window.WebSocket = class extends WebSocket {
  constructor(url: string | URL) {
    const local = new URL(url)
    if (local.host !== location.host) throw new Error('Unexpected signaling host')
    local.protocol = 'ws:'
    super(local)
  }
}

// Exercise the viewer's transient ICE recovery path without dropping the
// underlying channel. This lets us detect input sent behind the overlay.
declare const vide: import('../src/shared/types').VideApi
let peer: RTCPeerConnection
window.RTCPeerConnection = class extends RTCPeerConnection {
  constructor(config?: RTCConfiguration) {
    super(config)
    peer = this
  }
}

function checkRecovery() {
  const input = document.createElement('input')
  document.getElementById('root')!.append(input)
  input.focus()
  Object.defineProperty(peer, 'connectionState', { configurable: true, value: 'disconnected' })
  peer.dispatchEvent(new Event('connectionstatechange'))
  const modal = document.querySelector('dialog:modal')
  input.focus()
  if (!modal || document.activeElement === input) throw new Error('Keyboard focus escaped the recovery dialog')
  vide.ptyInput('fixture', 'hidden')
  Reflect.deleteProperty(peer, 'connectionState')
  peer.dispatchEvent(new Event('connectionstatechange'))
  if (document.querySelector('dialog:modal') || document.activeElement !== input) throw new Error('Focus not restored')
  vide.ptyInput('fixture', 'visible')
  input.remove()
}

async function waitFor(condition: () => boolean, label: string) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for ' + label)
}

async function checkViewerTerminals() {
  await checkReplay()
  await waitFor(() => !!document.querySelector('[aria-label="Offline task: exited"]'), 'exit during disconnect')
  await waitFor(() => !!document.querySelector('.xterm'), 'selected terminal')
  await waitFor(() => !!document.querySelector('[aria-label="Database migration: waiting"]'), 'hidden terminal status')
  const mac = /mac|darwin/i.test(navigator.platform)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: mac, ctrlKey: !mac, shiftKey: !mac }))
  const palette = () => document.querySelector<HTMLInputElement>('.sheet-panel input')
  await waitFor(() => !!palette(), 'command palette')
  const input = palette()!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, 'migration')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(() => {
    const buttons = document.querySelectorAll('.sheet-panel button')
    return buttons.length === 1 && !!buttons[0].textContent?.includes('Database migration')
  }, 'unopened terminal by saved title')
  for (const value of ['hidden', 'visible']) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  // The host replies to this read after the preceding attach on the ordered channel.
  await vide.stateLoad()
  await new Promise(requestAnimationFrame)
  if (document.activeElement !== input) throw new Error('Reattaching the terminal took focus from the palette')
  Reflect.deleteProperty(document, 'visibilityState')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await waitFor(() => !palette(), 'palette dismissal')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: mac, ctrlKey: !mac, shiftKey: !mac }))
  const picker = () => document.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]:enabled')
  await waitFor(() => !!picker(), 'base branch picker')
  const trigger = picker()!
  trigger.click()
  await waitFor(() => document.activeElement?.getAttribute('role') === 'option', 'branch list focus')
  const escape = () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
  escape()
  await waitFor(
    () => document.activeElement === trigger && trigger.getAttribute('aria-expanded') === 'false',
    'nested Escape'
  )
  escape()
  await waitFor(() => !picker(), 'workspace dialog dismissal')
}

// This script only runs against the in-memory workspace fixture.
async function checkDeletionDialogs() {
  const workspaces = () => document.querySelectorAll<HTMLElement>('[title="Delete workspace"]')
  const panel = () => document.querySelector('.sheet-panel')
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.sheet-panel button')).find((b) => b.textContent === label)
  async function open() {
    workspaces()[0].click()
    await waitFor(() => !!panel(), 'workspace confirmation')
    const checkbox = panel()?.querySelector<HTMLInputElement>('input[type=checkbox]')
    if (
      !checkbox ||
      checkbox.checked ||
      button('Delete Workspace')?.disabled ||
      !panel()?.textContent?.includes('teardown')
    )
      throw new Error('Expected a single deletion confirmation with branch deletion off')
    return checkbox
  }
  const first = await open()
  first.click()
  button('Cancel')!.click()
  await waitFor(() => !panel(), 'dialog cancellation')
  await open()
  button('Delete Workspace')!.click()
  await waitFor(() => !panel() && workspaces().length === 1, 'workspace removal')
  workspaces()[0].click()
  await waitFor(() => !!panel(), 'dirty workspace confirmation')
  if (panel()?.querySelector('input[type=checkbox]')) throw new Error('Unexpected branch deletion option')
  button('Delete Workspace')!.click()
  await waitFor(() => !panel() && !workspaces().length, 'dirty workspace removal')
}
async function checkDisconnectedComposer(typeDraft: boolean) {
  const field = () => document.querySelector<HTMLTextAreaElement>('.dock textarea')
  await waitFor(() => field()?.placeholder === 'Terminal unavailable', 'mobile terminal disconnect')
  const input = field()!
  if (typeDraft) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(input, 'try again')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await waitFor(() => !!document.querySelector('.dock [aria-label=Send]:disabled'), 'blocked send while disconnected')
  if (!document.querySelector('.dock [aria-label=Enter]:disabled')) throw new Error('Terminal keys still active')
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await new Promise(requestAnimationFrame)
  if (input.value !== 'try again') throw new Error('Disconnected terminal lost its draft')
}

async function checkEarlyInput() {
  await waitFor(() => !!document.activeElement?.matches('.xterm textarea'), 'new terminal focus')
  const input = document.activeElement!
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', 'echo hello')
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
  // The host processes this read after any prematurely forwarded input.
  await vide.stateLoad()
}

Object.assign(window, {
  checkDeletionDialogs,
  checkRecovery,
  checkViewerTerminals,
  checkDisconnectedComposer,
  checkEarlyInput
})
