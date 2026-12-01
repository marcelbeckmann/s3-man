import { useState } from 'react'
import { api, call, describeError } from '../api'
import { useTransfers } from '../state/transfers'
import { useUi } from '../state/ui'

const STATUS_LABELS = { queued: 'Queued', running: 'Running…', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' } as const

async function run(action: Promise<unknown>): Promise<void> {
  try {
    await action
  } catch (error) {
    useUi.getState().notify('error', describeError(error).message)
  }
}

export function TransferPanel() {
  const jobs = useTransfers((state) => state.jobs)
  const [open, setOpen] = useState(true)
  const active = jobs.filter((job) => job.status === 'running' || job.status === 'queued').length
  const hasFinished = jobs.some((job) => job.status === 'done' || job.status === 'failed' || job.status === 'cancelled')

  return (
    <section className="transfers" aria-label="Transfers">
      <header>
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? '▾' : '▸'} Transfers {active > 0 && <span className="badge">{active}</span>}
        </button>
        <span className="spacer" />
        {hasFinished && <button onClick={() => void run(call(api().transfers.clearFinished()))}>Clear finished</button>}
      </header>
      {open && (
        <ul>
          {jobs.length === 0 && <li className="empty">No transfers yet. Drag items between the panes or use the arrow buttons.</li>}
          {jobs.map((job) => (
            <li key={job.id} className={`job ${job.status}`}>
              <span className="job-label" title={job.label}>
                {job.label}
              </span>
              <span className="job-status">{STATUS_LABELS[job.status]}</span>
              {job.error && <span className="job-error">{job.error}</span>}
              {(job.status === 'running' || job.status === 'queued') && (
                <button onClick={() => void run(call(api().transfers.cancel({ id: job.id })))}>Cancel</button>
              )}
              {(job.status === 'failed' || job.status === 'cancelled') && (
                <button onClick={() => void run(call(api().transfers.retry({ id: job.id })))}>Retry</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
