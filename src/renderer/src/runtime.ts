// Each Electron view has a fixed machine for its lifetime. Only the local
// view can use host integrations. A remote desktop still has a native window.
export function runtimeFor(machine?: string) {
  const local = machine === 'local'
  const viewer = machine === undefined
  return {
    machine: machine ?? 'local',
    local,
    viewer,
    remoteDesktop: !viewer && !local,
    nativeWindow: !viewer,
    canOpenIde: local,
    canPickDirectory: local,
    canBrowseWorkspace: local,
    canManageDevices: local
  }
}

export const runtime = runtimeFor(globalThis.window?.machines?.current)
