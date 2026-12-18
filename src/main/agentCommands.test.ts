import { expect, it } from 'vitest'
import { claude, codex } from '../shared/providers'
import { acceptsPrompt, taskLaunch, resumePrefix } from './agentCommands'

it.each([claude, codex])('keeps task text separate from $id shell commands', (kind) => {
  const task = 'one line\nnext line'
  expect(acceptsPrompt(kind)).toBe(true)
  expect(resumePrefix(kind)).toBe(kind.command + ' ' + kind.resume)
  expect(taskLaunch(kind.command, task, 'darwin').argv).toEqual([...kind.command.split(' '), '--', task])
  const windows = taskLaunch(kind.command, task, 'win32')
  expect(windows.env.VIDE_INITIAL_TASK).toBe(task)
  expect(windows.argv.at(-1)).toBe(kind.command + ' -- $env:VIDE_INITIAL_TASK')
  expect(acceptsPrompt({ ...kind, id: 'other' })).toBe(false)
  expect(acceptsPrompt({ ...kind, command: kind.command + ' --extra' })).toBe(false)
})
