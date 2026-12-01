import type { DownloadRequest, UploadRequest } from '../shared/ipc'
import type { Entry } from '../shared/types'
import { api, call, describeError } from './api'
import { findEntry } from './lib/bucketIndex'
import { withoutNestedItems } from './lib/folderTree'
import { useBrowser } from './state/browser'
import { currentConnection } from './state/connection'
import { useUi } from './state/ui'

const notify = (kind: 'error' | 'info', message: string, errorKind?: string): void => useUi.getState().notify(kind, message, errorKind)

function reportError(error: unknown): void {
  const { kind, message } = describeError(error)
  notify('error', message, kind)
}

const selectedEntries = (entries: readonly Entry[], selected: ReadonlySet<string>): readonly Entry[] =>
  entries.filter((entry) => selected.has(entry.key))

/**
 * The selected S3 items, including rows nested in expanded folders (found through the bucket index).
 * An item inside another selected folder is dropped: the folder already covers it.
 */
function selectedS3Items(): readonly Entry[] {
  const { s3, s3Index } = useBrowser.getState()
  const index = s3Index?.status === 'ready' && s3Index.bucket === s3.bucket ? s3Index.folders : undefined
  const found: Entry[] = []
  for (const key of s3.selected) {
    const entry = s3.entries.find((candidate) => candidate.key === key) ?? (index ? findEntry(index, key) : undefined)
    if (entry && entry.kind !== 'bucket') found.push(entry)
  }
  return withoutNestedItems(found)
}

type DraftTransfer = Omit<UploadRequest, 'conflictPolicy'> | Omit<DownloadRequest, 'conflictPolicy'>

function buildDraft(direction: 'upload' | 'download'): DraftTransfer | string {
  const { s3, local } = useBrowser.getState()
  const connection = currentConnection()
  if (direction === 'upload') {
    if (s3.bucket === null) return 'Open a bucket on the S3 side first.'
    const items = selectedEntries(local.entries, local.selected).filter((e) => e.kind !== 'bucket')
    if (items.length === 0) return 'Select files or folders on the local side to upload.'
    return {
      direction,
      connection,
      bucket: s3.bucket,
      prefix: s3.prefix,
      items: items.map((entry) => ({ kind: entry.kind === 'folder' ? 'folder' : 'file', name: entry.name, path: entry.key })),
    }
  }
  if (s3.bucket === null) return 'Open a bucket on the S3 side first.'
  if (local.path === '') return 'Open a local folder first.'
  const items = selectedS3Items()
  if (items.length === 0) return 'Select files or folders on the S3 side to download.'
  return {
    direction,
    connection,
    bucket: s3.bucket,
    localDir: local.path,
    items: items.map((entry) => ({ kind: entry.kind === 'folder' ? 'folder' : 'file', name: entry.name, key: entry.key })),
  }
}

/** Transfers the current selection of the source pane into the folder open in the other pane. */
let transferInFlight = false

export async function transferSelection(direction: 'upload' | 'download'): Promise<void> {
  if (transferInFlight) return
  transferInFlight = true
  try {
    await startTransfer(direction)
  } finally {
    transferInFlight = false
  }
}

async function startTransfer(direction: 'upload' | 'download'): Promise<void> {
  const draft = buildDraft(direction)
  if (typeof draft === 'string') {
    notify('info', draft)
    return
  }
  try {
    const probe = { ...draft, conflictPolicy: 'overwrite' as const }
    const conflicts = await call(api().transfers.findConflicts(probe))
    let conflictPolicy: 'overwrite' | 'skip' = 'overwrite'
    if (conflicts.length > 0) {
      const choice = await useUi.getState().askConflict(conflicts)
      if (choice === 'cancel') return
      conflictPolicy = choice
    }
    const ids = await call(api().transfers.enqueue({ ...draft, conflictPolicy }))
    notify('info', ids.length === 0 ? 'Nothing to transfer.' : `Queued ${ids.length} transfer${ids.length === 1 ? '' : 's'}.`)
  } catch (error) {
    reportError(error)
  }
}

export async function deleteSelectedS3(): Promise<void> {
  const { s3 } = useBrowser.getState()
  if (s3.bucket === null) return
  const items = selectedS3Items()
  if (items.length === 0) return
  const summary = items.length === 1 ? `"${items[0]!.name}"` : `${items.length} items`
  const nested = items.some((item) => !item.key.startsWith(s3.prefix) || item.key.slice(s3.prefix.length).replace(/\/$/, '').includes('/'))
  const where = items.length === 1 ? `s3://${s3.bucket}/${items[0]!.key}` : `s3://${s3.bucket}/${s3.prefix}${nested ? ' (including subfolders)' : ''}`
  if (!window.confirm(`Delete ${summary} from ${where}? This cannot be undone.`)) return
  try {
    await call(
      api().s3.delete({
        connection: currentConnection(),
        bucket: s3.bucket,
        items: items.map((entry) => ({ kind: entry.kind === 'folder' ? 'folder' : 'file', key: entry.key })),
      }),
    )
    notify('info', `Deleted ${summary}.`)
  } catch (error) {
    reportError(error)
  } finally {
    // Items are deleted one by one, so even a failed request may have removed some of them.
    await useBrowser.getState().refreshS3()
  }
}

export async function editSelectedFile(entry: Entry): Promise<void> {
  const { s3 } = useBrowser.getState()
  if (s3.bucket === null || entry.kind !== 'file') return
  try {
    await call(api().editor.open({ connection: currentConnection(), bucket: s3.bucket, key: entry.key }))
  } catch (error) {
    reportError(error)
  }
}

export function startDuplicate(entry: Entry): void {
  const { s3 } = useBrowser.getState()
  if (s3.bucket === null || entry.kind !== 'folder') return
  useUi.getState().openDuplicate({ bucket: s3.bucket, prefix: entry.key, name: entry.name })
}

export async function ssoLogin(profile: string): Promise<void> {
  try {
    notify('info', 'Complete the sign-in in your browser…')
    await call(api().profiles.ssoLogin({ profile }))
    notify('info', 'Signed in. Reloading…')
    await useBrowser.getState().refreshS3()
  } catch (error) {
    reportError(error)
  }
}

export function startAlias(entry: Entry): void {
  const { s3 } = useBrowser.getState()
  if (s3.bucket === null || entry.kind !== 'folder') return
  useUi.getState().openAlias({ bucket: s3.bucket, prefix: entry.key, name: entry.name })
}
