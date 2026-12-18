import { existsSync } from 'fs'
import { isAbsolute } from 'path'
import { randomInt } from 'crypto'

export type CdpSend = (method: string, params?: Record<string, unknown>, session?: string) => Promise<any>
export type Frames = Map<string, { session: string; url: string }>
export type CdpListener = (method: string, params: any, session?: string) => void
export type Cdp = { send: CdpSend; frames: () => Promise<Frames>; on: (listener: CdpListener) => () => void }
export type Ref = { node: number; frame?: string; role: string; name: string }
export type PageOutline = { id: string; text: string; refs: Map<string, Ref> }
// Unique across tabs, including tabs restored from disk after an app restart.
let sequence = randomInt(2 ** 40)

type AXNode = {
  nodeId: string
  backendDOMNodeId?: number
  ignored?: boolean
  role?: { value: string }
  name?: { value: string }
  properties?: { name: string; value: { value: unknown } }[]
  childIds?: string[]
}

type Entry = { depth: number; role: string; name: string; node?: number; frame?: string; detail?: string }

const INTERACTIVE = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'treeitem'
])
const LANDMARKS = new Set(['banner', 'navigation', 'main', 'complementary', 'contentinfo', 'form', 'search', 'dialog'])
const MAX_LINES = 600

const KEYS: Record<string, [code: string, keyCode: number, text?: string]> = {
  Enter: ['Enter', 13, '\r'],
  Tab: ['Tab', 9],
  Escape: ['Escape', 27],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  ArrowUp: ['ArrowUp', 38],
  ArrowDown: ['ArrowDown', 40],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowRight: ['ArrowRight', 39],
  Home: ['Home', 36],
  End: ['End', 35],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
  Space: ['Space', 32, ' ']
}
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 }

function property(node: AXNode, name: string): unknown {
  return node.properties?.find((p) => p.name === name)?.value.value
}

function walk(node: AXNode, byId: Map<string, AXNode>, depth: number, out: Entry[]): void {
  const role = node.role?.value ?? ''
  const name = accessibleName(node)
  const children = (d: number): void => {
    for (const id of node.childIds ?? []) {
      const child = byId.get(id)
      if (child) walk(child, byId, d, out)
    }
  }
  if (node.ignored || !role || role === 'none' || role === 'generic' || role === 'presentation') return children(depth)
  if (INTERACTIVE.has(role) && node.backendDOMNodeId) {
    const value = property(node, 'value')
    const checked = property(node, 'checked')
    const detail = [
      typeof value === 'string' && value && role !== 'button' ? `value="${value.slice(0, 60)}"` : '',
      checked === 'true' || checked === true ? 'checked' : '',
      property(node, 'expanded') === true ? 'expanded' : '',
      property(node, 'disabled') === true ? 'disabled' : ''
    ]
      .filter(Boolean)
      .join(' ')
    out.push({ depth, role, name, node: node.backendDOMNodeId, detail })
    return
  }
  if (role === 'heading' && name) {
    out.push({ depth, role: `heading${property(node, 'level') ? ` ${property(node, 'level')}` : ''}`, name })
    return
  }
  if (LANDMARKS.has(role)) {
    out.push({ depth, role, name })
    return children(depth + 1)
  }
  if ((role === 'StaticText' || role === 'staticText') && name) {
    out.push({ depth, role: 'text', name })
    return
  }
  children(depth)
}

function accessibleName(node: AXNode): string {
  return (node.name?.value ?? '').replace(/\s+/g, ' ').trim()
}

const labelFunction =
  'function () { return this.isConnected ? (this.getAttribute("aria-label") || this.textContent || "").replace(/\\s+/g, " ").trim() : null }'

async function clickables(send: CdpSend, known: Set<number>): Promise<Entry[]> {
  const objectGroup = 'vide-clickables'
  const { result } = await send('Runtime.evaluate', {
    objectGroup,
    expression: `(() => {
      const skip = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION'])
      const found = []
      for (const el of document.querySelectorAll('[onclick], [tabindex]:not([tabindex="-1"]), div, span, li, td, img, svg, label')) {
        if (found.length >= 50) break
        if (skip.has(el.tagName) || el.closest('a, button')) continue
        const style = getComputedStyle(el)
        if (style.cursor !== 'pointer' && !el.hasAttribute('onclick') && !el.hasAttribute('tabindex')) continue
        if (el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer' && !el.hasAttribute('onclick')) continue
        const rect = el.getBoundingClientRect()
        if (!rect.width || !rect.height || !(el.getAttribute('aria-label') || el.textContent || '').trim()) continue
        found.push(el)
      }
      return found
    })()`
  })
  if (!result?.objectId) return []
  try {
    const { result: items } = await send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true })
    const entries = await Promise.all(
      items.map(async (item: { name: string; value?: { objectId?: string } }): Promise<Entry[]> => {
        const objectId = item.value?.objectId
        if (!/^\d+$/.test(item.name) || !objectId) return []
        const { node } = await send('DOM.describeNode', { objectId })
        if (known.has(node.backendNodeId)) return []
        const label = await send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: labelFunction,
          returnByValue: true
        })
        return label.result.value
          ? [{ depth: 0, role: 'clickable', name: label.result.value, node: node.backendNodeId }]
          : []
      })
    )
    return entries.flat()
  } finally {
    await send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {})
  }
}

async function tree(send: CdpSend, session: string | undefined, depth: number): Promise<Entry[]> {
  await send('Accessibility.enable', {}, session)
  const { nodes } = (await send('Accessibility.getFullAXTree', {}, session)) as { nodes: AXNode[] }
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const entries: Entry[] = []
  if (nodes[0]) walk(nodes[0], byId, depth, entries)
  return entries
}

export async function snapshot(cdp: Cdp): Promise<PageOutline> {
  const entries = await tree(cdp.send, undefined, 0)
  entries.push(
    ...(await clickables(cdp.send, new Set(entries.flatMap((e) => (e.node ? [e.node] : [])))).catch(() => []))
  )
  for (const [frame, { session, url }] of await cdp.frames()) {
    const inner = await tree(cdp.send, session, 1).catch(() => [])
    if (inner.length) entries.push({ depth: 0, role: 'iframe', name: url }, ...inner.map((e) => ({ ...e, frame })))
  }
  const id = 's' + (++sequence).toString(36)
  const refs = new Map<string, Ref>()
  const lines = entries.slice(0, MAX_LINES).map((e) => {
    const indent = '  '.repeat(e.depth)
    const name = e.name.slice(0, 120)
    if (!e.node) return `${indent}${e.role}${name ? ` "${name}"` : ''}`
    const ref = `@${id}e${refs.size + 1}`
    refs.set(ref, { node: e.node, frame: e.frame, role: e.role, name: e.name })
    return `${indent}[${ref}] ${e.role} "${name || '(unlabeled)'}"${e.detail ? ` ${e.detail}` : ''}`
  })
  if (entries.length > MAX_LINES) lines.push(`… ${entries.length - MAX_LINES} more lines omitted`)
  return { id, text: lines.join('\n'), refs }
}

export function refOf(refs: Map<string, Ref> | undefined, ref: string): Ref {
  const found = refs?.get(ref.startsWith('@') ? ref : `@${ref}`)
  if (!found) throw new Error(`Stale or unknown ref ${ref}; run snapshot again for fresh refs`)
  return found
}

export function isRef(value: string): boolean {
  return /^@?s[a-z0-9]+e\d+$/.test(value)
}

async function stale<T>(run: Promise<T>): Promise<T> {
  try {
    return await run
  } catch (error) {
    if (/No node|Could not compute box model|Node is detached|Frame .* not found|No frame/i.test(String(error)))
      throw new Error('Element is gone or hidden; run snapshot again for fresh refs')
    throw error
  }
}

// A virtualized list can reuse a live DOM node for a different control.
// Check the label and role, but allow scrolling, layout shifts and field edits.
async function checkedSession(cdp: Cdp, ref: Ref): Promise<string | undefined> {
  const target = ref.frame ? (await cdp.frames()).get(ref.frame)?.session : undefined
  if (ref.frame && !target) throw new Error('The iframe for this ref is gone; run snapshot again for fresh refs')
  const backendNodeId = ref.node
  if (ref.role === 'clickable') {
    const { object } = await stale(cdp.send('DOM.resolveNode', { backendNodeId }, target))
    const objectId = object.objectId
    try {
      const { result } = await cdp.send(
        'Runtime.callFunctionOn',
        { objectId, functionDeclaration: labelFunction, returnByValue: true },
        target
      )
      if (result.value === ref.name) return target
    } finally {
      await cdp.send('Runtime.releaseObject', { objectId }, target).catch(() => {})
    }
  } else {
    const { nodes } = await stale(
      cdp.send('Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: false }, target)
    )
    const node = (nodes as AXNode[]).find((n) => n.backendDOMNodeId === backendNodeId)
    if (node && !node.ignored && node.role?.value === ref.role && accessibleName(node) === ref.name) return target
  }
  throw new Error('Element changed; run snapshot again for fresh refs')
}

async function center(cdp: Cdp, ref: Ref): Promise<{ x: number; y: number; session?: string }> {
  const target = await checkedSession(cdp, ref)
  let dx = 0
  let dy = 0
  if (ref.frame) {
    const { backendNodeId } = await stale(cdp.send('DOM.getFrameOwner', { frameId: ref.frame }))
    await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId })
    await stale(cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: ref.node }, target))
    const { model } = await stale(cdp.send('DOM.getBoxModel', { backendNodeId }))
    dx = model.content[0]
    dy = model.content[1]
  } else await stale(cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: ref.node }))
  const { model } = await stale(cdp.send('DOM.getBoxModel', { backendNodeId: ref.node }, target))
  const [x1, y1, , , x3, y3] = model.content as number[]
  return { x: dx + (x1 + x3) / 2, y: dy + (y1 + y3) / 2, session: target }
}

export async function click(cdp: Cdp, ref: Ref): Promise<{ x: number; y: number }> {
  const { x, y } = await center(cdp, ref)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
  return { x: Math.round(x), y: Math.round(y) }
}

export async function hover(cdp: Cdp, ref: Ref): Promise<{ x: number; y: number }> {
  const { x, y } = await center(cdp, ref)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  return { x: Math.round(x), y: Math.round(y) }
}

export async function scroll(cdp: Cdp, direction: string, amount: number): Promise<void> {
  const delta = { up: [0, -amount], down: [0, amount], left: [-amount, 0], right: [amount, 0] }[direction]
  if (!Array.isArray(delta) || !Number.isFinite(amount) || !(amount > 0))
    throw new Error('Use scroll up|down|left|right [PIXELS] or scroll REF')
  const { cssLayoutViewport: view } = await cdp.send('Page.getLayoutMetrics')
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: view.clientWidth / 2,
    y: view.clientHeight / 2,
    deltaX: delta[0],
    deltaY: delta[1]
  })
  // Give the compositor a paint before reading the page. A hidden tab may
  // not receive animation frames.
  await cdp.send('Runtime.evaluate', {
    expression:
      'new Promise(done => { setTimeout(done, 150); requestAnimationFrame(() => requestAnimationFrame(() => done())) })',
    awaitPromise: true,
    returnByValue: true
  })
}

export async function scrollTo(cdp: Cdp, ref: Ref): Promise<{ x: number; y: number }> {
  const { x, y } = await center(cdp, ref)
  return { x: Math.round(x), y: Math.round(y) }
}

export async function fill(cdp: Cdp, ref: Ref, value: string): Promise<void> {
  const target = await checkedSession(cdp, ref)
  const { object } = await stale(cdp.send('DOM.resolveNode', { backendNodeId: ref.node }, target))
  const { result } = await cdp
    .send(
      'Runtime.callFunctionOn',
      {
        objectId: object.objectId,
        returnByValue: true,
        arguments: [{ value }],
        functionDeclaration: `function (value) {
      this.scrollIntoView({ block: 'center' })
      if (this.tagName === 'SELECT') {
        const option = [...this.options].find((o) => o.value === value || o.label.trim() === value)
        if (!option) return 'No option "' + value + '"'
        this.value = option.value
        this.dispatchEvent(new Event('input', { bubbles: true }))
        this.dispatchEvent(new Event('change', { bubbles: true }))
        return 'selected'
      }
      this.focus()
      if (typeof this.select === 'function') this.select()
      else { const range = document.createRange(); range.selectNodeContents(this); getSelection().removeAllRanges(); getSelection().addRange(range) }
      return 'focused'
    }`
      },
      target
    )
    .finally(() => cdp.send('Runtime.releaseObject', { objectId: object.objectId }, target).catch(() => {}))
  if (!result) throw new Error('Field is no longer available; run snapshot again')
  if (result.value === 'selected') return
  if (result.value !== 'focused') throw new Error(result.value)
  if (value) await cdp.send('Input.insertText', { text: value }, target)
  else await press(cdp.send, 'Backspace', target)
}

export async function upload(cdp: Cdp, ref: Ref, files: string[]): Promise<{ uploaded: number }> {
  if (!files.length) throw new Error('upload requires at least one file')
  for (const file of files) if (!isAbsolute(file) || !existsSync(file)) throw new Error(`File not found: ${file}`)
  const target = await checkedSession(cdp, ref)
  try {
    await stale(cdp.send('DOM.setFileInputFiles', { files, backendNodeId: ref.node }, target))
  } catch (error) {
    if (!/not a file input/i.test(String(error))) throw error
    await stale(cdp.send('DOM.setFileInputFiles', { files, backendNodeId: await chooser(cdp, ref, target) }, target))
  }
  return { uploaded: files.length }
}

async function chooser(cdp: Cdp, ref: Ref, target?: string): Promise<number> {
  let timer: NodeJS.Timeout | undefined
  let off = (): void => {}
  const opened = new Promise<number>((resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('Element is not a file input and clicking it opened no file chooser')),
      5000
    )
    off = cdp.on((method, params, session) => {
      // Electron reports the main page's session as an empty string.
      if (method !== 'Page.fileChooserOpened' || (session || undefined) !== target) return
      if (params.backendNodeId) resolve(params.backendNodeId)
      else
        reject(
          new Error('The page opened a file picker without a file input (showOpenFilePicker); it cannot be filled')
        )
    })
  })
  opened.catch(() => {})
  try {
    await cdp.send('Page.enable', {}, target)
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true }, target)
    await click(cdp, ref)
    return await opened
  } finally {
    clearTimeout(timer)
    off()
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }, target).catch(() => {})
  }
}

export function keyEvent(combo: string) {
  const parts = combo.split('+')
  const key = parts.pop() ?? ''
  const modifiers = parts.reduce((sum, part) => {
    const bit = MODIFIERS[part]
    if (!bit) throw new Error(`Unknown modifier ${part}`)
    return sum | bit
  }, 0)
  const named = KEYS[key]
  if (!named && key.length !== 1) throw new Error(`Unknown key ${key}`)
  const [code, keyCode, text] = named ?? [
    /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : '',
    key.toUpperCase().charCodeAt(0),
    key
  ]
  const name = named ? (key === 'Space' ? ' ' : key) : key
  const typed = modifiers & ~8 ? undefined : text
  return { name, code, keyCode, modifiers, typed }
}

export async function press(send: CdpSend, combo: string, session?: string): Promise<void> {
  const { name, code, keyCode, modifiers, typed } = keyEvent(combo)
  await send(
    'Input.dispatchKeyEvent',
    {
      type: typed ? 'keyDown' : 'rawKeyDown',
      key: name,
      code,
      windowsVirtualKeyCode: keyCode,
      modifiers,
      ...(typed ? { text: typed, unmodifiedText: typed } : {})
    },
    session
  )
  await send(
    'Input.dispatchKeyEvent',
    { type: 'keyUp', key: name, code, windowsVirtualKeyCode: keyCode, modifiers },
    session
  )
}

export function parseViewport(value: string | undefined): { width: number; height: number } | null {
  if (!value || value === 'off') return null
  const match = /^(\d{2,4})x(\d{2,4})$/.exec(value.trim())
  if (!match) throw new Error('Use viewport WIDTHxHEIGHT (for example 390x844) or viewport off')
  return { width: Number(match[1]), height: Number(match[2]) }
}
