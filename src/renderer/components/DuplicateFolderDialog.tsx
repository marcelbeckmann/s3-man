import { useEffect, useState } from 'react'
import type { DuplicatePreview } from '../../shared/ipc'
import { parentPrefix, validateFolderName } from '../../shared/s3Paths'
import { api, call, describeError } from '../api'
import { formatBytes } from '../lib/entries'
import { currentConnection } from '../state/connection'
import { useUi, type DuplicateTarget } from '../state/ui'
import { useBrowser } from '../state/browser'

const PREVIEW_DEBOUNCE_MS = 300

function useBucketNames(): readonly string[] {
  const [names, setNames] = useState<readonly string[]>([])
  useEffect(() => {
    call(api().s3.listBuckets({ connection: currentConnection() })).then(
      (entries) => setNames(entries.map((entry) => entry.name)),
      () => setNames([]),
    )
  }, [])
  return names
}

function DuplicateForm({ target }: { readonly target: DuplicateTarget }) {
  const closeDuplicate = useUi((state) => state.closeDuplicate)
  const notify = useUi((state) => state.notify)
  const buckets = useBucketNames()
  const [name, setName] = useState(`${target.name}-copy`)
  const [destinationBucket, setDestinationBucket] = useState(target.bucket)
  const [parent, setParent] = useState(parentPrefix(target.prefix))
  const [allowMerge, setAllowMerge] = useState(false)
  const [preview, setPreview] = useState<DuplicatePreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const nameCheck = validateFolderName(name)
  const request = {
    connection: currentConnection(),
    bucket: target.bucket,
    prefix: target.prefix,
    destinationBucket,
    destinationParentPrefix: parent,
    newName: name,
    allowMerge,
  }

  useEffect(() => {
    setPreview(null)
    setProblem(null)
    if (!nameCheck.ok) return
    let cancelled = false
    const timer = setTimeout(() => {
      call(api().s3.previewDuplicate(request)).then(
        (result) => {
          if (!cancelled) setPreview(result)
        },
        (error: unknown) => {
          if (!cancelled) setProblem(describeError(error).message)
        },
      )
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, destinationBucket, parent])

  const canSubmit = nameCheck.ok && preview !== null && !submitting && (!preview.destinationHasObjects || allowMerge)

  const submit = async (): Promise<void> => {
    setSubmitting(true)
    try {
      await call(api().s3.duplicate(request))
      notify('info', 'Duplication started. Follow its progress in the transfers panel.')
      closeDuplicate()
      void useBrowser.getState().refreshS3()
    } catch (error) {
      setProblem(describeError(error).message)
      setSubmitting(false)
    }
  }

  return (
    <div className="overlay">
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dup-title"
        onSubmit={(event) => {
          event.preventDefault()
          if (canSubmit) void submit()
        }}
      >
        <h2 id="dup-title">Duplicate folder</h2>
        <p className="muted">
          Source: s3://{target.bucket}/{target.prefix}
        </p>
        <label>
          New folder name
          <input autoFocus value={name} onChange={(event) => setName(event.target.value)} aria-invalid={!nameCheck.ok} />
        </label>
        {!nameCheck.ok && <p className="field-error">{nameCheck.reason}</p>}
        <label>
          Destination bucket
          <select value={destinationBucket} onChange={(event) => setDestinationBucket(event.target.value)}>
            {[...new Set([target.bucket, ...buckets])].map((bucket) => (
              <option key={bucket} value={bucket}>
                {bucket}
              </option>
            ))}
          </select>
        </label>
        <label>
          Destination parent folder
          <input value={parent} placeholder="(bucket root)" onChange={(event) => setParent(event.target.value)} />
        </label>
        {preview && (
          <p className="preview">
            Will copy <strong>{preview.objects}</strong> object{preview.objects === 1 ? '' : 's'} ({formatBytes(preview.bytes)}) to{' '}
            <code>
              s3://{preview.destinationBucket}/{preview.destinationPrefix}
            </code>
            . The copy runs inside S3; nothing is downloaded.
          </p>
        )}
        {preview?.destinationHasObjects && (
          <label className="check">
            <input type="checkbox" checked={allowMerge} onChange={(event) => setAllowMerge(event.target.checked)} />
            The destination already contains objects. Merge into it (same-named objects are overwritten).
          </label>
        )}
        {problem && (
          <p className="field-error" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={closeDuplicate}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!canSubmit}>
            Duplicate
          </button>
        </div>
      </form>
    </div>
  )
}

export function DuplicateFolderDialog() {
  const target = useUi((state) => state.duplicateTarget)
  return target ? <DuplicateForm key={`${target.bucket}/${target.prefix}`} target={target} /> : null
}
