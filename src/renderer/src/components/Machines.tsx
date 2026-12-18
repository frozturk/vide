import { runtime } from '../runtime'
import type { ReactNode } from 'react'
import type { Destination, Machine } from '../../../shared/machines'
import { useStore } from '../store'
import { navigableMachines } from '../workspaceNavigation'
import { StatusMark } from './StatusMark'

const current = runtime.machine

function select(target: Destination): void {
  if (!useStore.getState().machineActive) return
  const { panelPinned, panelWidth, expandedMachines } = useStore.getState()
  void window.machines
    ?.select({ ...target, sidebar: { panelPinned, panelWidth, expandedMachines } })
    .catch((e) => alert(e.message))
}

export function MachineBadge(): React.JSX.Element | null {
  const name = useStore((s) => s.machines.find((m) => m.id === current)?.name)
  if (current === 'local') return null
  return (
    <button
      title="Return to this computer"
      aria-label="Return to this computer"
      onClick={() => select({ machine: 'local' })}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      className="mr-2 flex max-w-[25%] shrink-0 items-center gap-1.5 rounded-md bg-sky-400/10 px-2 py-1 text-xs font-medium text-sky-300 hover:bg-sky-400/20"
    >
      <span>←</span>
      <span className="truncate">{name ?? 'Remote'}</span>
    </button>
  )
}

export function MachineList({ children }: { children: ReactNode }): React.JSX.Element {
  const machines = navigableMachines(useStore((s) => s.machines))
  if (machines.length < 2) return <>{children}</>
  return (
    <>
      {machines.map((m) => (
        <MachineGroup key={m.id} machine={m}>
          {m.id === current ? children : null}
        </MachineGroup>
      ))}
    </>
  )
}

function MachineGroup({ machine: m, children }: { machine: Machine; children: ReactNode }): React.JSX.Element {
  const expanded = useStore((s) => s.expandedMachines.includes(m.id))
  const toggle = () =>
    useStore.setState(({ expandedMachines }) => ({
      expandedMachines: expanded ? expandedMachines.filter((id) => id !== m.id) : [...expandedMachines, m.id]
    }))
  const here = m.id === current
  const data = m.overview
  const open = (dest: Omit<Destination, 'machine'>) => select({ machine: m.id, ...dest })
  const pending = Object.values(data?.pending ?? {}).some(Boolean)
  const row =
    'flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-zinc-300 hover:bg-zinc-800'
  return (
    <section className="mb-2 border-b border-zinc-800/80 pb-2 last:border-b-0">
      <div className="mb-1 flex min-w-0 items-center gap-1 rounded-lg px-1 hover:bg-zinc-900">
        <button
          title={m.id}
          className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-1.5 text-left"
          aria-expanded={expanded}
          onClick={toggle}
        >
          <svg
            className={`h-3 w-3 shrink-0 text-zinc-500 ${expanded ? '' : '-rotate-90'}`}
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="m2 4 4 4 4-4" />
          </svg>
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
          <span className={`truncate text-[13px] font-semibold ${here ? 'text-zinc-100' : 'text-zinc-400'}`}>
            {m.name}
          </span>
        </button>
        {here ? (
          <span className="pr-1 text-[11px] text-sky-400">Current</span>
        ) : (
          <button className="p-1 text-[11px] text-zinc-400 hover:text-white" onClick={() => open({})}>
            Open
          </button>
        )}
      </div>
      {expanded &&
        (here ? (
          children
        ) : (
          <>
            <button className={row} onClick={() => open({ chat: 'all' })}>
              Vide Chat{pending && <span className="h-2 w-2 rounded-full bg-amber-400" />}
            </button>
            {data?.projects.map((p) => {
              const spaces = data.workspaces.filter((w) => w.projectId === p.id)
              return (
                <div key={p.id} className="mt-1.5">
                  <button
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-[11px] font-semibold text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                    onClick={() => open({ chat: p.id })}
                  >
                    <span className="truncate uppercase tracking-wide">{p.name}</span>
                    <span>Chat{data.pending?.[p.id] ? ' •' : ''}</span>
                  </button>
                  {spaces.map((w) => {
                    const agents = data.agents.filter((a) => a.workspaceId === w.id)
                    return (
                      <div key={w.id} className="mb-1">
                        <button className={row} onClick={() => open({ workspace: w.id })}>
                          <span className="truncate">{w.name}</span>
                        </button>
                        {w.workers.map(({ agentId, scope }, index) => (
                          <button
                            className={row + ' pl-6! text-xs! text-sky-400!'}
                            key={agentId}
                            onClick={() => open({ worker: agentId, chat: scope })}
                          >
                            Worker {w.workers.length > 1 ? index + 1 : ''} · {scope === 'all' ? 'All projects' : p.name}
                          </button>
                        ))}
                        {agents.map((a) => (
                          <button
                            key={a.id}
                            onClick={() => open({ agent: a.id, workspace: w.id })}
                            className={row + ' pl-6! text-xs! text-zinc-400!'}
                            title={a.title + (a.status ? ' · ' + a.status : '')}
                          >
                            {a.status ? (
                              <StatusMark status={a.status} size={10} />
                            ) : (
                              <span className="text-zinc-600">›</span>
                            )}
                            <span className="truncate">{a.title}</span>
                          </button>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </>
        ))}
    </section>
  )
}
