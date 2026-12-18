import { ipcRenderer } from 'electron'
import { RtcLink, type RtcCommand } from '../shared/rtc'

const links = new Map<string, RtcLink>()
ipcRenderer.on('rtc:command', (_, id: string, cmd: RtcCommand) => {
  if (cmd.t === 'start') {
    links.get(id)?.run({ t: 'close' })
    links.set(id, new RtcLink(cmd.offerer, (event) => ipcRenderer.send('rtc:event', id, event)))
  }
  links.get(id)?.run(cmd)
  if (cmd.t === 'close') links.delete(id)
})
