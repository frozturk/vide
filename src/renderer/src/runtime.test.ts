import { expect, it } from 'vitest'
import { runtimeFor } from './runtime'

it.each([
  ['local', true, true, false],
  ['studio', false, true, true],
  [undefined, false, false, false]
] as const)('uses the correct host integrations for %s', (machine, local, nativeWindow, remoteDesktop) => {
  expect(runtimeFor(machine)).toMatchObject({
    nativeWindow,
    remoteDesktop,
    viewer: !nativeWindow,
    canOpenIde: local,
    canBrowseWorkspace: local,
    canPickDirectory: local,
    canManageDevices: local
  })
})
