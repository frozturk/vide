const el = (id) => document.getElementById(id)
let locked = false
let networkId = ''
let idle
let busy = false

function hideKey() {
  el('value').textContent = ''
  el('reveal').hidden = true
  el('copy').textContent = 'Copy key'
}
function show(section) {
  for (const id of ['gate', 'overview', 'detail']) el(id).hidden = section !== id
  el('lock').hidden = section === 'gate'
}
function lock() {
  clearTimeout(idle)
  locked = true
  networkId = ''
  hideKey()
  for (const id of ['name', 'networks', 'keys', 'devices']) el(id).replaceChildren()
  for (const form of document.forms) form.reset()
  show('gate')
}
function resetTimer() {
  clearTimeout(idle)
  if (!locked) idle = setTimeout(lock, 10 * 60 * 1000)
}
async function request(action, data = {}) {
  if (locked) throw new Error('Dashboard locked.')
  const response = await fetch('/api/admin', {
    method: 'POST',
    redirect: 'manual',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, networkId, ...data })
  })
  if (
    response.type === 'opaqueredirect' ||
    response.status === 401 ||
    response.status === 403 ||
    response.headers.get('content-type')?.startsWith('text/html')
  ) {
    lock()
    throw new Error('Cloudflare Access needs to verify your sign-in again.')
  }
  if (response.status === 503) throw new Error('Check the relay’s Cloudflare Access settings.')
  if (response.status === 404) throw new Error('This item no longer exists. Refresh the list.')
  if (!response.ok) throw new Error('Unable to complete that action.')
  const value = response.status === 204 ? null : await response.json()
  if (locked) throw new Error('Dashboard locked.')
  return value
}
async function run(task) {
  if (busy) return
  busy = true
  resetTimer()
  el('error').hidden = true
  try {
    await task()
  } catch (error) {
    el('error').textContent = error.message
    el('error').hidden = false
    el('error').scrollIntoView({ block: 'nearest' })
  } finally {
    busy = false
  }
}
function node(tag, text, cls = '') {
  const item = document.createElement(tag)
  item.textContent = text
  item.className = cls
  return item
}
function render(id, items, empty, renderItem) {
  const rows = items.map((item) => {
    const li = node('li', '')
    renderItem(li, item)
    return li
  })
  el(id).replaceChildren(...(rows.length ? rows : [node('li', empty, 'empty')]))
}
async function overview() {
  hideKey()
  const networks = await request('list')
  networkId = ''
  render('networks', networks, 'Create a network to enroll your first device.', (li, item) => {
    const button = node('button', '', 'network link')
    button.append(node('span', item.name), node('em', 'Open →'))
    button.onclick = () => run(() => detail(item.id))
    li.append(button)
  })
  show('overview')
}
async function detail(id = networkId) {
  const data = await request('details', { networkId: id })
  networkId = id
  el('name').textContent = data.name
  render('keys', data.keys, 'No active keys', (li, item) => {
    const button = node('button', 'Revoke', 'link danger')
    button.onclick = () =>
      run(async () => {
        if (!confirm('Stop new enrollments with “' + item.name + '”?')) return
        await request('revokeKey', { keyId: item.id })
        hideKey()
        await detail()
      })
    const label = node('span', item.name)
    label.append(node('small', 'Key ID · ' + item.id.slice(-8)))
    li.append(label, button)
  })
  render('devices', data.devices, 'No enrolled devices', (li, item) => {
    const label = node('span', item.name)
    label.append(node('small', (item.role === 'viewer' ? 'Viewer' : 'Desktop') + ' · ' + item.id))
    const button = node('button', 'Remove', 'link danger')
    button.onclick = () =>
      run(async () => {
        if (!confirm('Disconnect “' + item.name + '” and remove it from this network?')) return
        await request('revokeDevice', { deviceId: item.id })
        await detail()
      })
    li.append(label, button)
  })
  show('detail')
}
function onSubmit(id, task) {
  const form = el(id)
  form.onsubmit = (event) => {
    event.preventDefault()
    const input = form.querySelector('input')
    const value = input.value.trim()
    if (!value || busy) return
    input.value = ''
    void run(() => task(value))
  }
}
onSubmit('create', async (name) => detail((await request('create', { name })).id))
onSubmit('issue', async (name) => {
  if (!el('reveal').hidden && !confirm('Have you saved the previous key? It will be hidden.')) return
  const { key } = await request('issue', { name })
  hideKey()
  el('value').textContent = key
  el('reveal').hidden = false
  el('reveal').scrollIntoView({ block: 'nearest' })
  await detail()
})
el('rename').onclick = () =>
  run(async () => {
    const name = prompt('Network name', el('name').textContent)?.trim()
    if (!name) return
    await request('rename', { name })
    await detail()
  })
el('delete').onclick = () =>
  run(async () => {
    const name = el('name').textContent
    const answer = prompt(
      'All keys and devices will be revoked immediately. Type “' + name + '” to delete this network.'
    )
    if (answer === null) return
    if (answer !== name) throw new Error('Network name did not match. Nothing was deleted.')
    await request('delete', { confirm: answer })
    await overview()
  })
el('back').onclick = () => run(overview)
el('refresh').onclick = () => run(() => detail())
el('copy').onclick = () =>
  run(async () => {
    await navigator.clipboard.writeText(el('value').textContent)
    el('copy').textContent = 'Copied'
  })
el('dismiss').onclick = hideKey
el('lock').onclick = lock
el('resume').onclick = () => location.reload()
window.addEventListener('pagehide', lock)
void run(async () => {
  try {
    await overview()
  } catch (error) {
    lock()
    throw error
  }
})
