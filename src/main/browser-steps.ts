import {
  click,
  fill,
  hover,
  isRef,
  keyEvent,
  press,
  refOf,
  scroll,
  scrollTo,
  upload,
  type Cdp,
  type PageOutline
} from './browser-agent'

export type Step = { action: string; value: string }

function literal(value: string): string {
  if (!value.startsWith('"')) return value
  try {
    return JSON.parse(value)
  } catch {
    throw new Error('Expected a JSON string or unquoted text')
  }
}

// Parse the whole plan before issuing even the first mutation. No shell expansion.
export function parseRun(input: string, page?: PageOutline): Step[] {
  const lines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (!lines.length || lines.length > 32) throw new Error('run requires 1–32 commands')
  if (lines.at(-1) === 'snapshot') lines.pop()
  return lines.map((line, i) => {
    const [, action, arg = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(line)!
    try {
      return parseStep(action, arg, page)
    } catch (error) {
      throw new Error(`Step ${i + 1} (${action}): ${error instanceof Error ? error.message : error}. No steps ran.`)
    }
  })
}

function parseStep(action: string, arg: string, page?: PageOutline): Step {
  let value = arg
  switch (action) {
    case 'click':
    case 'hover':
      refOf(page?.refs, arg)
      break
    case 'fill': {
      const match = /^(\S+)\s+([\s\S]+)$/.exec(arg)
      if (!match) throw new Error('Expected REF TEXT (use "" to clear)')
      refOf(page?.refs, match[1])
      value = match[1] + ' ' + literal(match[2])
      break
    }
    case 'wait':
    case 'type':
      value = literal(arg)
      if (!value) throw new Error('Missing text')
      break
    case 'press':
      keyEvent(arg)
      break
    case 'scroll':
      if (isRef(arg)) refOf(page?.refs, arg)
      else if (!/^(up|down|left|right)(?:\s+[1-9]\d{0,6})?$/.test(arg))
        throw new Error('Expected direction and optional pixels, or a ref')
      break
    default:
      throw new Error('Unsupported run command')
  }
  return { action, value }
}

export async function interact(client: Cdp, page: PageOutline | undefined, { action, value }: Step): Promise<void> {
  switch (action) {
    case 'click':
    case 'hover':
    case 'fill':
    case 'upload': {
      const [ref, ...rest] = value.split(action === 'upload' ? '\n' : ' ')
      const target = refOf(page?.refs, ref)
      if (action === 'click') await click(client, target)
      else if (action === 'hover') await hover(client, target)
      else if (action === 'upload') await upload(client, target, rest)
      else await fill(client, target, rest.join(' '))
      break
    }
    case 'scroll': {
      const [first, amount = '600'] = value.trim().split(/\s+/)
      if (isRef(first)) await scrollTo(client, refOf(page?.refs, first))
      else await scroll(client, first || 'down', Number(amount))
      break
    }
    case 'type':
      await client.send('Input.insertText', { text: value })
      break
    case 'press':
      await press(client.send, value || 'Enter')
      break
    default:
      throw new Error('Unknown browser action')
  }
}

// Only diff against the exact page the caller saw. A new document, another
// caller's snapshot, or changed controls always get a self-contained outline.
export function outlineText(page: PageOutline, previous?: PageOutline, since?: string): string {
  const full = `Snapshot ${page.id}\n${page.text}`
  if (!previous || since !== previous.id || previous.refs.size !== page.refs.size) return full
  const old = [...previous.refs.values()]
  let index = 0
  for (const ref of page.refs.values()) {
    const prior = old[index++]
    if (prior.node !== ref.node || prior.frame !== ref.frame || prior.role !== ref.role || prior.name !== ref.name)
      return full
  }
  const before = previous.text.replaceAll(`[@${previous.id}e`, `[@${page.id}e`).split('\n')
  const after = page.text.split('\n')
  let start = 0
  while (start < before.length && before[start] === after[start]) start++
  let a = before.length,
    b = after.length
  while (a > start && b > start && before[a - 1] === after[b - 1]) {
    a--
    b--
  }
  const change =
    a === start && b === start
      ? 'No changes'
      : `At line ${start + 1}, remove ${a - start} and insert ${b - start}:\n${after.slice(start, b).join('\n')}`
  const delta = `Snapshot ${page.id} since ${since} (replace @${since}e with @${page.id}e in retained refs)\n${change}`
  return delta.length < full.length ? delta : full
}
