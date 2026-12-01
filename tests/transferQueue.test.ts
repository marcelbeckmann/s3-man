import { describe, expect, test, vi } from 'vitest'
import { AwsError } from '../src/main/aws/awsRunner'
import { createTransferQueue } from '../src/main/transfers/queue'

interface Deferred {
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}
function deferred(): Deferred {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup(concurrency = 2) {
  const onChange = vi.fn()
  const queue = createTransferQueue({ concurrency, onChange })
  return { queue, onChange }
}

describe('createTransferQueue', () => {
  test('runs a job and marks it done', async () => {
    const { queue } = setup()
    const job = deferred()

    const id = queue.add('upload a.txt', () => job.promise)
    expect(queue.snapshot().find((j) => j.id === id)?.status).toBe('running')

    job.resolve()
    await flush()

    expect(queue.snapshot().find((j) => j.id === id)?.status).toBe('done')
  })

  test('limits the number of concurrently running jobs and starts queued ones as slots free up', async () => {
    const { queue } = setup(2)
    const jobs = [deferred(), deferred(), deferred()]
    const ids = jobs.map((job, index) => queue.add(`job ${index}`, () => job.promise))

    expect(queue.snapshot().map((j) => j.status)).toEqual(['running', 'running', 'queued'])

    jobs[0]!.resolve()
    await flush()

    expect(queue.snapshot().find((j) => j.id === ids[2])?.status).toBe('running')
  })

  test('records a friendly error message when a job fails', async () => {
    const { queue } = setup()
    const id = queue.add('x', () => Promise.reject(new AwsError('access-denied', 'Access denied for this operation.')))
    await flush()

    expect(queue.snapshot().find((j) => j.id === id)).toMatchObject({ status: 'failed', error: 'Access denied for this operation.' })
  })

  test('uses a generic message for unexpected errors without leaking details', async () => {
    const { queue } = setup()
    const id = queue.add('x', () => Promise.reject(new Error('secret internals')))
    await flush()

    const job = queue.snapshot().find((j) => j.id === id)!
    expect(job.status).toBe('failed')
    expect(job.error).toBe('The transfer failed.')
  })

  test('cancelling a running job aborts its signal and marks it cancelled', async () => {
    const { queue } = setup()
    let seen: AbortSignal | undefined
    const id = queue.add('x', (signal) => {
      seen = signal
      return new Promise<void>((_, reject) =>
        signal.addEventListener('abort', () => reject(new AwsError('cancelled', 'The operation was cancelled.'))),
      )
    })

    queue.cancel(id)
    await flush()

    expect(seen?.aborted).toBe(true)
    expect(queue.snapshot().find((j) => j.id === id)?.status).toBe('cancelled')
  })

  test('cancelling a queued job prevents it from ever starting', async () => {
    const { queue } = setup(1)
    const first = deferred()
    const task = vi.fn().mockResolvedValue(undefined)
    queue.add('first', () => first.promise)
    const queuedId = queue.add('second', task)

    queue.cancel(queuedId)
    first.resolve()
    await flush()

    expect(task).not.toHaveBeenCalled()
    expect(queue.snapshot().find((j) => j.id === queuedId)?.status).toBe('cancelled')
  })

  test('retry re-runs a failed job under the same id', async () => {
    const { queue } = setup()
    const task = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(undefined)
    const id = queue.add('x', task)
    await flush()

    queue.retry(id)
    await flush()

    expect(task).toHaveBeenCalledTimes(2)
    expect(queue.snapshot().find((j) => j.id === id)?.status).toBe('done')
  })

  test('retry ignores jobs that are not failed or cancelled', async () => {
    const { queue } = setup()
    const task = vi.fn().mockResolvedValue(undefined)
    const id = queue.add('x', task)
    await flush()

    queue.retry(id)
    await flush()

    expect(task).toHaveBeenCalledTimes(1)
  })

  test('clearFinished removes done, failed and cancelled jobs only', async () => {
    const { queue } = setup(1)
    const running = deferred()
    queue.add('done', () => Promise.resolve())
    await flush()
    queue.add('running', () => running.promise)

    queue.clearFinished()

    expect(queue.snapshot().map((j) => j.label)).toEqual(['running'])
  })

  test('notifies listeners with immutable snapshots on every change', async () => {
    const { queue, onChange } = setup()
    queue.add('x', () => Promise.resolve())
    await flush()

    const first = onChange.mock.calls[0]![0] as readonly { status: string }[]
    const last = onChange.mock.calls.at(-1)![0] as readonly { status: string }[]
    expect(first[0]!.status).toBe('running')
    expect(last[0]!.status).toBe('done')
  })

  test('cancelAll aborts running jobs and cancels queued ones', async () => {
    const { queue } = setup(1)
    const signals: AbortSignal[] = []
    const hang = (signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new AwsError('cancelled', 'cancelled'))))
    }
    queue.add('first', hang)
    queue.add('second', hang)

    queue.cancelAll()
    await flush()

    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(true)
    expect(queue.snapshot().map((j) => j.status)).toEqual(['cancelled', 'cancelled'])
  })

  test('a job whose task completes despite an abort is reported as done, not cancelled', async () => {
    const { queue } = setup()
    const job = deferred()
    const id = queue.add('x', () => job.promise)

    queue.cancel(id)
    job.resolve()
    await flush()

    expect(queue.snapshot().find((j) => j.id === id)?.status).toBe('done')
  })

  test('activeCount counts queued and running jobs', async () => {
    const { queue } = setup(1)
    const first = deferred()
    queue.add('a', () => first.promise)
    queue.add('b', () => Promise.resolve())
    expect(queue.activeCount()).toBe(2)
    first.resolve()
    await flush()
    expect(queue.activeCount()).toBe(0)
  })
})
