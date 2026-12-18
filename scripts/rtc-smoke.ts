import { viewerLifecycle } from './viewer-lifecycle'
// Bundle into out/main after building the app. Exercise the shipped sandbox
// preload and actual Chromium DTLS/SCTP with two ephemeral local devices.
import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { rtcView } from '../src/main/rtc'
import { desktopKeys, makeKeys } from '../src/main/deviceKeys'
import { Direct } from '../src/shared/direct'
import { readSignal } from '../src/shared/protocol'

app.setPath('userData', mkdtempSync(join(tmpdir(), 'vide-rtc-')))
const timeout = setTimeout(() => {
  console.error('RTC smoke test timed out')
  app.exit(1)
}, 65000)
app.on('web-contents-created', (_, wc) => {
  wc.on('preload-error', (_, __, error) => {
    throw error
  })
})
app
  .whenReady()
  .then(async () => {
    const people = ['a', 'b'].map((id) => ({ id: id.repeat(32), session: crypto.randomUUID() }))
    const identities = await Promise.all(people.map(async (p) => desktopKeys(p.id, await makeKeys())))
    const body = '😀'.repeat(600000)
    const bytes = new Uint8Array(256 * 1024).fill(123)
    for (const first of [true, false]) {
      // Drop the first offer on the pinned connection. A freshly created
      // answerer must be able to request a new offer without an attempt ID.
      let dropOffer = !first
      let requested = false
      const codes: string[] = []
      const links: Direct[] = []
      const views: ReturnType<typeof rtcView>[] = []
      await new Promise<void>((resolve, reject) => {
        for (const n of [0, 1]) {
          const view = rtcView(
            (_, event) => links[n].event(event),
            () => reject(new Error('renderer failed'))
          )
          views.push(view)
          links.push(
            new Direct({
              local: people[n],
              remote: people[1 - n],
              identity: identities[n],
              command: (cmd) => view.command('peer', cmd),
              signal: (signal) => {
                const payload = readSignal(signal)
                if (!payload) return reject(new Error('Unexpected signal: ' + signal.kind))
                if (payload.kind === 'request-offer') requested = true
                if (dropOffer && payload.kind === 'offer') {
                  dropOffer = false
                  links[1].start(false, true)
                  return
                }
                links[1 - n].signal(payload)
              },
              state: (state) => {
                console.log(n, state.status)
                if (['rejected', 'changed', 'failed'].includes(state.status)) reject(new Error(state.status))
                if (state.code && state.status === 'verifying') {
                  assert(first)
                  codes[n] = state.code
                  if (codes[0] && codes[1]) {
                    assert.equal(codes[0], codes[1])
                    for (const link of links) link.confirm(codes[0])
                  }
                }
                if (!n && state.status === 'direct') links[0].write({ t: 'test', body })
              },
              receive: (msg) => {
                if (n) {
                  assert(!(msg instanceof Uint8Array) && msg.body === body)
                  links[n].write(bytes)
                } else {
                  assert(msg instanceof Uint8Array && Buffer.from(msg).equals(bytes))
                  resolve()
                }
              }
            })
          )
        }
        if (first) links[1].start(false)
        links[0].start(true)
      })
      assert.equal(requested, !first)
      for (const link of links) link.close()
      for (const view of views) view.close()
    }
    await viewerLifecycle()
    clearTimeout(timeout)
    console.log('Verified pairing, pinned reconnect, large UTF-8 and binary frames')
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
