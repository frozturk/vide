import { expect, it } from 'vitest'
import { outlineText, parseRun } from './browser-steps'

function page(id: string, text = 'Ready', node = 1) {
  const ref = `@${id}e1`
  return {
    id,
    text: `[${ref}] textbox "Name"\ntext "${text}"\n` + 'text "unchanged"\n'.repeat(30),
    refs: new Map([[ref, { node, role: 'textbox', name: 'Name' }]])
  }
}

it('handles quoted text, empty fields, CRLF and an explicit final snapshot', () => {
  expect(parseRun('fill @s1e1 ""\r\n\ntype "  Hello \\"there\\"  "\nwait Two words\nsnapshot', page('s1'))).toEqual([
    { action: 'fill', value: '@s1e1 ' },
    { action: 'type', value: '  Hello "there"  ' },
    { action: 'wait', value: 'Two words' }
  ])
  expect(() => parseRun('')).toThrow()
  expect(() => parseRun('snapshot\npress Enter')).toThrow()
  expect(() => parseRun('press Enter\n'.repeat(33))).toThrow()
  expect(() => parseRun('type "oops')).toThrow()
})

it('only sends a delta against the requested baseline with the same controls', () => {
  const prior = page('s1')
  const next = page('s2', 'Done')
  const delta = outlineText(next, prior, 's1')
  expect(delta).toContain('Snapshot s2 since s1')
  expect(delta).toContain('At line 2, remove 1 and insert 1:\ntext "Done"')
  expect(delta).not.toContain('unchanged')
  expect(outlineText(page('s3'), prior, 's1')).toContain('No changes')
  expect(outlineText(next, prior, 's0')).toContain(next.text)
  expect(outlineText(next, page('s1', 'Ready', 2), 's1')).toContain(next.text)
  expect(outlineText(next, undefined, 's1')).toContain(next.text)
})
