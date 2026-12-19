import type { LinkState } from '../../../shared/pairing'

interface Props {
  link: LinkState
  confirm(): void
  reject(): void
  retry(): void
}

export function PairDevice({ link, confirm, reject, retry }: Props) {
  const { status, code } = link
  const label = {
    connecting: 'Connecting directly…',
    direct: 'Connected · P2P',
    reconnecting: 'Reconnecting…',
    verifying: 'Compare this code on both devices in Remote access. Confirm only if they match.',
    waiting: 'Waiting for confirmation on the other device…',
    failed:
      link.reason === 'no-answer'
        ? 'No answer from the other device. Check that Vide is open there, then retry.'
        : 'Direct connection failed. Check that both devices are awake and online, then retry.',
    changed: 'Device key changed. Access blocked. Remove the affected device and enroll it again.',
    rejected: 'Device verification failed or was cancelled.'
  }[status]
  const button = 'rounded-lg bg-zinc-800 px-3 py-2 text-sm text-zinc-100'
  return (
    <div className="px-3 py-2 text-sm text-zinc-300" role="status">
      <p className={status === 'direct' ? 'text-emerald-400' : ''}>{label}</p>
      {code && <p className="my-3 font-mono text-2xl tracking-widest text-white">{code}</p>}
      {code && (
        <div className="flex gap-2">
          {status === 'verifying' && (
            <button className="rounded-lg bg-zinc-100 px-3 py-2 text-sm font-medium text-zinc-950" onClick={confirm}>
              Codes match
            </button>
          )}
          <button className={button} onClick={reject}>
            Cancel
          </button>
        </div>
      )}
      {(status === 'failed' || status === 'rejected') && (
        <button className={button + ' mt-3'} onClick={retry}>
          Retry
        </button>
      )}
    </div>
  )
}
