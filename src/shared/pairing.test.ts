import { expect, it, vi } from 'vitest'
import { Pairing, base64, curve, signature, type Body, type Identity, type LinkState } from './pairing'

async function identity(): Promise<Identity> {
  const keys = await crypto.subtle.generateKey(curve, false, ['sign', 'verify'])
  const pins = new Map<string, string>()
  return {
    key: base64(await crypto.subtle.exportKey('raw', keys.publicKey)),
    sign: (data) => crypto.subtle.sign(signature, keys.privateKey, data),
    pin: async (peer) => pins.get(peer),
    remember: async (peer, key) => {
      pins.set(peer, key)
    }
  }
}

function connect(keys: Identity[], modify = (body: Body): Body => body, fingerprint = 'A') {
  const endpoints = ['a', 'b'].map((id) => ({ id, session: crypto.randomUUID() }))
  const states: LinkState[] = []
  const receive = vi.fn()
  const fail = vi.fn()
  const links: Pairing[] = []
  for (const n of [0, 1]) {
    links.push(
      new Pairing({
        local: endpoints[n],
        remote: endpoints[1 - n],
        identity: keys[n],
        send: (data) => links[1 - n].receive(n ? data : modify(data)),
        state: (state) => {
          states[n] = state
        },
        receive,
        fail,
        authenticated: vi.fn()
      })
    )
  }
  links[0].open('A', 'B')
  links[1].open('B', fingerprint)
  return { links, states, receive, fail }
}

it('gates both directions, requires matching confirmations and remembers both identities', async () => {
  const keys = await Promise.all([identity(), identity()])
  const { states, receive, links } = connect(keys)
  await vi.waitFor(() => expect(states.map((s) => s.status)).toEqual(['verifying', 'verifying']))
  expect(states[0].code).toMatch(/^\d{4} \d{4}$/)
  expect(states[0].code).toBe(states[1].code)
  links[0].confirm(states[0].code!)
  links[1].confirm('wrong')
  await vi.waitFor(() => expect(states[0].status).toBe('waiting'))
  links[0].send({ t: 'invoke' })
  links[1].send(Uint8Array.of(1))
  expect(receive).not.toHaveBeenCalled()
  expect(await keys[0].pin('b')).toBeUndefined()
  links[1].confirm(states[1].code!)
  await vi.waitFor(() => expect(states.map((s) => s.status)).toEqual(['direct', 'direct']))
  links[1].send({ t: 'invoke' })
  expect(receive).toHaveBeenCalledWith({ t: 'invoke' })
  const next = connect(keys)
  await vi.waitFor(() => expect(next.states.map((s) => s.status)).toEqual(['direct', 'direct']))
  const changed = connect([keys[0], await identity()])
  await vi.waitFor(() => expect(changed.fail).toHaveBeenCalledWith('changed'))
  expect(await keys[0].pin('b')).toBe(keys[1].key)
})

it('rejects a changed DTLS endpoint and replayed proofs on a fresh connection', async () => {
  const keys = await Promise.all([identity(), identity()])
  const mismatch = connect(keys, undefined, 'different')
  await vi.waitFor(() => expect(mismatch.fail).toHaveBeenCalled())
  let proof: Body | undefined
  const first = connect(keys, (msg) => {
    if (!(msg instanceof Uint8Array) && msg.t === 'proof') proof = msg
    return msg
  })
  await vi.waitFor(() => expect(first.states[1]?.status).toBe('verifying'))
  const replay = connect(keys, (msg) => (!(msg instanceof Uint8Array) && msg.t === 'proof' ? proof! : msg))
  await vi.waitFor(() => expect(replay.fail).toHaveBeenCalledWith('rejected'))
  expect(replay.receive).not.toHaveBeenCalled()
})

it('rejects application packets before verification and cancels pending confirmations on close', async () => {
  const keys = await Promise.all([identity(), identity()])
  const early = connect(keys, () => ({ t: 'invoke', ch: 'state:load' }))
  await vi.waitFor(() => expect(early.fail).toHaveBeenCalled())
  expect(early.receive).not.toHaveBeenCalled()
  const { links, states } = connect(keys)
  await vi.waitFor(() => expect(states[0]?.status).toBe('verifying'))
  links[0].close()
  links[0].confirm(states[0].code!)
  expect(await keys[0].pin('b')).toBeUndefined()
})
