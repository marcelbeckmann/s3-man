import { useEffect } from 'react'
import { useAliases } from '../state/aliases'
import { useBrowser } from '../state/browser'
import { useUi } from '../state/ui'

export function AliasManager() {
  const open = useUi((state) => state.aliasManagerOpen)
  const setOpen = useUi((state) => state.setAliasManagerOpen)
  const openAlias = useUi((state) => state.openAlias)
  const records = useAliases((state) => state.records)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  if (!open) return null

  const goTo = (bucket: string, prefix: string): void => {
    setOpen(false)
    void useBrowser.getState().openS3(bucket, prefix)
  }

  return (
    <div className="overlay">
      <div className="dialog wide" role="dialog" aria-modal="true" aria-labelledby="aliases-title">
        <h2 id="aliases-title">Folder aliases</h2>
        <p className="muted">Local names for S3 folders. They are stored only on this computer.</p>
        {records.length === 0 ? (
          <p className="empty">No aliases yet. Right-click a folder in S3 and choose “Set alias…”.</p>
        ) : (
          <ul className="alias-list">
            {records.map((record) => {
              const name = record.prefix.split('/').filter(Boolean).pop() ?? record.prefix
              return (
                <li key={`${record.bucket}/${record.prefix}`}>
                  <strong>{record.alias}</strong>
                  <code title={`s3://${record.bucket}/${record.prefix}`}>
                    {record.bucket}/{record.prefix}
                  </code>
                  <span className="alias-actions">
                    <button onClick={() => goTo(record.bucket, record.prefix)}>Open</button>
                    <button onClick={() => openAlias({ bucket: record.bucket, prefix: record.prefix, name })}>Edit</button>
                    <button className="danger" onClick={() => void useAliases.getState().remove(record.bucket, record.prefix)}>
                      Remove
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
        <div className="dialog-actions">
          <button className="primary" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
