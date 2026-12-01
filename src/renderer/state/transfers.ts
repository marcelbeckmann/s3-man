import { create } from 'zustand'
import type { TransferJob } from '../../shared/types'
import { api, call } from '../api'
import { useBrowser } from './browser'

interface TransfersState {
  readonly jobs: readonly TransferJob[]
  readonly start: () => () => void
}

/** Refreshes both panes when a job newly finishes, so new files show up without a manual reload. */
function newlyDone(before: readonly TransferJob[], after: readonly TransferJob[]): boolean {
  const previous = new Map(before.map((job) => [job.id, job.status]))
  return after.some((job) => job.status === 'done' && previous.get(job.id) !== 'done')
}

export const useTransfers = create<TransfersState>((set, get) => ({
  jobs: [],
  start: () => {
    const apply = (jobs: readonly TransferJob[]): void => {
      if (newlyDone(get().jobs, jobs)) {
        const browser = useBrowser.getState()
        void browser.refreshS3()
        void browser.refreshLocal()
      }
      set({ jobs })
    }
    call(api().transfers.list()).then(apply, () => undefined)
    return api().transfers.onChange(apply)
  },
}))
