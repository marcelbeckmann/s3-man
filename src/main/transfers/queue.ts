import { randomUUID } from 'node:crypto'
import type { TransferJob } from '../../shared/types'

const DEFAULT_CONCURRENCY = 2
const FINISHED_STATUSES: ReadonlySet<TransferJob['status']> = new Set(['done', 'failed', 'cancelled'])

export type TransferTask = (signal: AbortSignal) => Promise<void>

export interface TransferQueueOptions {
  readonly concurrency?: number
  readonly onChange: (jobs: readonly TransferJob[]) => void
}

export interface TransferQueue {
  add(label: string, task: TransferTask): string
  cancel(id: string): void
  retry(id: string): void
  cancelAll(): void
  clearFinished(): void
  snapshot(): readonly TransferJob[]
  activeCount(): number
}

interface JobRecord {
  readonly job: TransferJob
  readonly task: TransferTask
  readonly controller: AbortController | undefined
}

const GENERIC_FAILURE = 'The transfer failed.'

/** Only typed errors (AwsError, LocalFsError) carry messages written for users; anything else stays generic. */
function errorMessage(error: unknown): string {
  const typed = error instanceof Error && typeof (error as { kind?: unknown }).kind === 'string'
  return typed && error.message ? error.message : GENERIC_FAILURE
}

function isCancellation(error: unknown): boolean {
  return (error as { kind?: unknown } | null)?.kind === 'cancelled'
}

export function createTransferQueue(options: TransferQueueOptions): TransferQueue {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
  let records: readonly JobRecord[] = []

  const snapshot = (): readonly TransferJob[] => records.map((record) => record.job)
  const notify = (): void => options.onChange(snapshot())

  const update = (id: string, change: (record: JobRecord) => JobRecord): void => {
    records = records.map((record) => (record.job.id === id ? change(record) : record))
  }

  const finish = (id: string, status: TransferJob['status'], error?: string): void => {
    update(id, (record) => ({
      ...record,
      controller: undefined,
      job: { id, label: record.job.label, status, ...(error ? { error } : {}) },
    }))
  }

  const run = (record: JobRecord): void => {
    const controller = new AbortController()
    const { id } = record.job
    update(id, (current) => ({ ...current, controller, job: { id, label: current.job.label, status: 'running' } }))
    record
      .task(controller.signal)
      .then(
        () => finish(id, 'done'),
        (error: unknown) => {
          if (controller.signal.aborted || isCancellation(error)) finish(id, 'cancelled')
          else finish(id, 'failed', errorMessage(error))
        },
      )
      .finally(() => {
        startQueued()
        notify()
      })
  }

  const startQueued = (): void => {
    let running = records.filter((record) => record.job.status === 'running').length
    for (const record of records) {
      if (running >= concurrency) break
      if (record.job.status === 'queued') {
        run(record)
        running += 1
      }
    }
  }

  const add = (label: string, task: TransferTask): string => {
    const id = randomUUID()
    records = [...records, { job: { id, label, status: 'queued' }, task, controller: undefined }]
    startQueued()
    notify()
    return id
  }

  const cancel = (id: string): void => {
    const record = records.find((candidate) => candidate.job.id === id)
    if (!record) return
    if (record.job.status === 'queued') {
      finish(id, 'cancelled')
    } else if (record.job.status === 'running') {
      record.controller?.abort()
      return
    }
    notify()
  }

  const cancelAll = (): void => {
    for (const record of records) {
      if (record.job.status === 'queued') finish(record.job.id, 'cancelled')
      else if (record.job.status === 'running') record.controller?.abort()
    }
    notify()
  }

  const activeCount = (): number => records.filter((record) => record.job.status === 'queued' || record.job.status === 'running').length

  const retry = (id: string): void => {
    const record = records.find((candidate) => candidate.job.id === id)
    if (!record || (record.job.status !== 'failed' && record.job.status !== 'cancelled')) return
    update(id, (current) => ({ ...current, job: { id, label: current.job.label, status: 'queued' } }))
    startQueued()
    notify()
  }

  const clearFinished = (): void => {
    records = records.filter((record) => !FINISHED_STATUSES.has(record.job.status))
    notify()
  }

  return { add, cancel, cancelAll, retry, clearFinished, snapshot, activeCount }
}
