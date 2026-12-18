import { expect, it } from 'vitest'
import { matchReference, parseReferences } from './taskReferences'

const issue = {
  provider: 'tasks',
  id: 'ENG-12',
  title: 'Fix sidebar scrolling',
  url: 'https://example.test/team/ENG-12'
}

it('uses saved URLs for confirmed matches, with weaker evidence kept tentative', () => {
  expect(matchReference(issue, { name: 'code', references: [issue] })).toBe('linked')
  expect(
    matchReference(issue, { name: 'code', references: [{ ...issue, url: 'https://other.test/team/ENG-12' }] })
  ).toBe('possible')
  expect(matchReference(issue, { name: 'code', branch: 'vide/eng-12-fix' })).toBe('possible')
  expect(matchReference(issue, { name: 'fix-sidebar-scrolling' })).toBe('possible')
  expect(matchReference(issue, { name: 'code', assignments: ['Work on ENG-12 now'] })).toBe('possible')
  expect(matchReference(issue, { name: 'eng-123' })).toBeUndefined()
  expect(matchReference(issue, { name: 'other', assignments: [issue.url + '3'] })).toBeUndefined()
  expect(matchReference({ ...issue, id: '#12' }, { name: 'build-12' })).toBeUndefined()
})

it('validates and deduplicates task references', () => {
  expect(parseReferences(undefined)).toEqual([])
  expect(parseReferences([issue, issue])).toEqual([issue])
  expect(parseReferences([{ ...issue, type: 'pr', ci: 'passed' }])).toEqual([{ ...issue, type: 'pr' }])
  expect(() => parseReferences([{ ...issue, type: 'arbitrary' }])).toThrow()
  for (const url of ['javascript:alert(1)', 'file:///local', 'https://name:password@example.test/tag']) {
    expect(() => parseReferences([{ ...issue, url }])).toThrow()
  }
  expect(() => parseReferences([issue, issue], 1)).toThrow()
})
