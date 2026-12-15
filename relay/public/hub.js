const el = id => document.getElementById(id)
const form = document.querySelector('form')
const activate = location.pathname === '/activate'
const manage = location.pathname === '/manage'
const id = location.hash.slice(1)
if (location.hash) history.replaceState(null, '', location.pathname)
const title = (heading, text) => {
  el('title').textContent = heading
  el('subtitle').textContent = text
}
const post = (action, data) => fetch('/api/' + action, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(data), redirect: 'error', cache: 'no-store'
})
function showForm() {
  const join = !activate && !manage
  form.hidden = false
  el('list').replaceChildren()
  el('leave').hidden = true
  el('name-field').hidden = !join
  el('name').required = join
  el('code-field').hidden = !activate
  el('code').required = activate
  if (!join) {
    el('nav').textContent = 'Back to devices'
    el('nav').href = '/'
  }
  if (activate) {
    title('Enroll your desktop', 'Only enter a code from a Vide window on your own computer. Session access starts off.')
    el('submit').textContent = 'Enroll desktop'
    if (!/^[a-f0-9]{32}$/.test(id)) {
      form.hidden = true
      title('Start enrollment in Vide', 'Open Settings → Remote access on your desktop and choose Enroll.')
    }
  } else if (manage) {
    title('Manage devices', 'Enter the group token to review or revoke enrolled devices.')
    el('submit').textContent = 'View devices'
  } else title('Join your relay', 'This browser can view approved computers. It won’t share sessions of its own.')
}
function row(item, admin) {
  const li = document.createElement('li')
  const label = document.createElement('span')
  label.textContent = item.name
  const hint = document.createElement('small')
  label.append(hint)
  if (admin) {
    hint.textContent = (item.role === 'viewer' ? 'Viewer' : 'Desktop') + ' · ' + item.id
    const button = document.createElement('button')
    button.className = 'link danger'
    button.textContent = 'Revoke'
    button.onclick = () => {
      if (!confirm('Remove ' + item.name + ' from the relay?')) return
      form.dataset.revoke = item.id
      showForm()
      title('Revoke ' + item.name, 'Confirm with the relay token. This closes the device’s connections.')
      el('submit').textContent = 'Revoke device'
    }
    li.append(label, button)
  } else if (item.allowed) {
    const link = document.createElement('a')
    link.href = '/i/' + item.id + '/'
    hint.textContent = 'Connected'
    const open = document.createElement('em')
    open.textContent = 'Open →'
    link.append(label, open)
    li.append(link)
  } else {
    hint.textContent = item.online ? 'Waiting for access' : 'Offline'
    li.append(label)
  }
  return li
}
let timer
async function refresh() {
  clearTimeout(timer)
  try {
    const response = await fetch('/api/devices', { cache: 'no-store' })
    if (response.status === 401) return showForm()
    if (!response.ok) throw new Error()
    const { device, hosts } = await response.json()
    form.hidden = true
    el('leave').hidden = false
    title('Your computers', device.name + ' · ' + device.id + (hosts.some(h => h.allowed) ? '' : ' — Allow this device in Vide → Settings → Remote access on a computer.'))
    el('list').replaceChildren(...hosts.map(h => row(h, false)))
    el('error').textContent = ''
  } catch { el('error').textContent = 'Unable to reach the relay. Retrying…' }
  timer = setTimeout(refresh, 4000)
}
form.onsubmit = async event => {
  event.preventDefault()
  const token = el('token').value.trim()
  el('token').value = ''
  el('error').textContent = ''
  el('submit').disabled = true
  try {
    const revoke = form.dataset.revoke
    const action = revoke ? 'revoke' : activate ? 'activate' : manage ? 'manage' : 'join'
    const res = await post(action, { id: revoke || id, name: el('name').value, code: el('code').value, token })
    if (!res.ok) {
      el('error').textContent = res.status === 503 ? 'Relay enrollment is not configured.' : 'Check your relay token' + (activate ? ' and desktop code. Codes expire in five minutes.' : '.')
      return
    }
    form.hidden = true
    if (revoke) {
      delete form.dataset.revoke
      title('Device removed', 'It can no longer connect with that enrollment.')
    } else if (manage) {
      title('Enrolled devices', 'Removing a device disconnects it from every computer in the group.')
      el('list').replaceChildren(...(await res.json()).map(d => row(d, true)))
    } else if (activate) title('Desktop enrolled', 'Return to Vide to choose which devices can access your sessions.')
    else await refresh()
  } catch { el('error').textContent = 'Could not reach the relay.' }
  finally { el('submit').disabled = false }
}
el('leave').onclick = async () => {
  if (!confirm('Remove this browser from the relay?')) return
  try {
    if (!(await post('leave', {})).ok) throw new Error()
    location.reload()
  } catch { el('error').textContent = 'Could not remove this device. Try again.' }
}
if (activate || manage) showForm()
else refresh()
