// The fixture binds only to loopback. Keep the production viewer on wss.
if (location.hostname !== '127.0.0.1') throw new Error('Expected local signaling fixture')
window.WebSocket = class extends WebSocket {
  constructor(url: string | URL) {
    const local = new URL(url)
    if (local.host !== location.host) throw new Error('Unexpected signaling host')
    local.protocol = 'ws:'
    super(local)
  }
}

// This script only runs against the in-memory workspace fixture.
async function checkDeletionDialogs() {
  const waitFor = async (condition: () => boolean, label: string) => {
    for (let i = 0; i < 200; i++) {
      if (condition()) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('Timed out waiting for ' + label)
  }
  const workspaces = () => document.querySelectorAll<HTMLElement>('[title="Delete workspace"]')
  const panel = () => document.querySelector('.sheet-panel')
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.sheet-panel button')).find((b) => b.textContent === label)
  async function open() {
    workspaces()[0].click()
    await waitFor(() => !!panel(), 'workspace confirmation')
    const checkbox = panel()?.querySelector<HTMLInputElement>('input[type=checkbox]')
    const input = panel()?.querySelector<HTMLInputElement>('input:not([type])')
    if (!checkbox || !input || checkbox.checked || input.value || !button('Delete Workspace')?.disabled)
      throw new Error('Deletion dialog retained a previous decision')
    return { checkbox, input }
  }
  async function confirmName(input: HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, 'first')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await waitFor(() => button('Delete Workspace')?.disabled === false, 'delete button to enable')
  }
  const first = await open()
  first.checkbox.click()
  await confirmName(first.input)
  button('Cancel')!.click()
  await waitFor(() => !panel(), 'dialog cancellation')
  await confirmName((await open()).input)
  button('Delete Workspace')!.click()
  await waitFor(() => !panel() && workspaces().length === 1, 'workspace removal')
  await open()
  button('Cancel')!.click()
}
Object.assign(window, { checkDeletionDialogs })
