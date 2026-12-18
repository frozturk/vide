import { contextBridge, ipcRenderer } from 'electron'
import { createApi } from '../shared/api'
import type { MachineApi } from '../shared/machines'

function sub<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.off(channel, handler)
  }
}

const remote = process.argv.find((arg) => arg.startsWith('--vide-machine='))?.slice('--vide-machine='.length)
const machines: MachineApi = {
  current: remote || 'local',
  list: () => ipcRenderer.invoke('machines:list'),
  allow: (id, enabled) => ipcRenderer.invoke('machines:allow', id, enabled),
  pair: (route, action, code) => ipcRenderer.invoke('machines:pair', route, action, code),
  select: (target) => ipcRenderer.invoke('machines:select', target),
  ready: () => ipcRenderer.send('machines:ready'),
  failed: () => ipcRenderer.send('machines:failed'),
  onList: (cb) => sub('machines:changed', cb),
  onSelect: (cb) => sub('machines:selected', cb)
}
contextBridge.exposeInMainWorld('machines', machines)

const api = createApi(
  (channel, ...[arg]) => remote ? ipcRenderer.invoke('machines:invoke', channel, arg) : ipcRenderer.invoke(channel, arg),
  (channel, arg) => remote ? ipcRenderer.send('machines:send', channel, arg) : ipcRenderer.send(channel, arg),
  sub
)

if (!remote) {
  api.onTerminalSnapshot = (cb) => sub<{ id: string; agentId: string }>('chat:readTerminal', ({ id, agentId }) => {
    void cb(agentId).then(
      (snapshot) => ipcRenderer.send('chat:terminalResult', { id, snapshot }),
      () => ipcRenderer.send('chat:terminalResult', { id, snapshot: null })
    )
  })
}

if (remote) {
  api.pickDirectory = async () => null
  api.clipboardReadText = async () => ''
  api.openFileInIde = async () => {}
  api.openInIde = async () => {}
  api.configOpen = async () => {}
}
contextBridge.exposeInMainWorld('vide', api)
