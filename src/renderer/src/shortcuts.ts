import { runtime } from './runtime'
import type { BrowserShortcut } from '../../shared/browser-shortcuts'
import type { ChordId } from '../../shared/chords'
import { isMacPlatform, keyInput, matchAppBrowserShortcut, matchAppChord } from '../../shared/platform-shortcuts'
import {
  closeChat,
  closeDialog,
  closeOverlay,
  closeSearch,
  openSearch,
  openNewWorkspaceDialog,
  openSpawnDialog,
  panelKeyboardRelease,
  reloadConfig,
  requestClose,
  selectSibling,
  selectNextAttentionTerminal,
  selectTerminalSibling,
  selectWorkspace,
  toggleOverlay,
  togglePalette
} from './actions'
import { interaction, useStore } from './store'
import { workspaceNavigation } from './workspaceNavigation'

export function dismissInteraction(): boolean {
  const s = useStore.getState()
  switch (interaction(s)) {
    case 'terminal':
      return false
    case 'chat':
      closeChat()
      break
    case 'diff':
      closeOverlay()
      break
    case 'search':
      closeSearch()
      break
    case 'menu':
      useStore.setState({ toolbarMenu: null })
      break
    case 'drawer':
      useStore.setState({ drawerOpen: false })
      break
    default:
      closeDialog()
  }
  return true
}

export function dispatch(chord: ChordId | BrowserShortcut): void {
  const s = useStore.getState()
  const layer = interaction(s)
  if (layer !== 'terminal' && layer !== 'chat') {
    if (chord === 'close' || (layer === 'palette' && chord === 'palette') || (layer === 'diff' && chord === 'diff'))
      dismissInteraction()
    else if (layer === 'search' && chord === 'find') openSearch()
    return
  }
  if (['browser-close-tab', 'browser-new-tab', 'browser-reload', 'browser-address'].includes(chord)) {
    window.dispatchEvent(new CustomEvent('vide:browser-shortcut', { detail: chord }))
    return
  }
  if (s.chatScope && chord === 'close') return closeChat()
  if (s.chatScope && ['browser', 'diff', 'find'].includes(chord)) return
  if (chord.startsWith('jump-')) {
    const idx = Number(chord.slice(5)) - 1
    const workspace = workspaceNavigation(s.projects, s.workspaces, s.agents, s.workerTabs)[idx]
    if (workspace) selectWorkspace(workspace.id, 'click')
    return
  }
  switch (chord) {
    case 'prev':
      selectSibling(-1)
      break
    case 'next':
      selectSibling(1)
      break
    case 'spawn':
      openSpawnDialog()
      break
    case 'new-workspace':
      openNewWorkspaceDialog()
      break
    case 'close':
      void requestClose()
      break
    case 'browser':
      if (runtime.canBrowseWorkspace && s.selectedWorkspaceId) useStore.setState({ browserOpen: !s.browserOpen })
      break
    case 'diff':
      toggleOverlay('diff')
      break
    case 'palette':
      togglePalette()
      break
    case 'find':
      openSearch()
      break
    case 'next-attention':
      selectNextAttentionTerminal()
      break
    case 'next-terminal':
      selectTerminalSibling(1)
      break
    case 'reload-config':
      void reloadConfig()
      break
    case 'open-config':
      if (runtime.local) void window.vide.configOpen()
      break
  }
}

export function installKeyboard(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (document.querySelector('dialog[open]')) return
      const s = useStore.getState()
      if (!s.machineActive) return
      if (e.key === 'Escape') {
        // An expanded picker owns its first Escape and restores trigger focus.
        if (e.target instanceof Element && e.target.closest('[data-escape-owner]')) return
        if (dismissInteraction()) {
          e.preventDefault()
          e.stopPropagation()
        }
        return
      }
      const input = keyInput(e)
      const isMac = isMacPlatform(navigator.platform)
      const inBrowser = e.target instanceof Element && !!e.target.closest('[data-browser-pane]')
      const chord = (inBrowser ? matchAppBrowserShortcut(input, isMac) : null) ?? matchAppChord(input, isMac)
      if (!chord) return
      e.preventDefault()
      e.stopPropagation()
      dispatch(chord)
    },
    { capture: true }
  )
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Meta' || e.key === 'Control') panelKeyboardRelease()
  })
  window.addEventListener('blur', () => panelKeyboardRelease())
}
