import { useEffect } from 'react'
import { useUi, type ConflictChoice } from '../state/ui'

const MAX_LISTED = 8

export function ConflictDialog() {
  const conflict = useUi((state) => state.conflict)
  const closeConflict = useUi((state) => state.closeConflict)

  useEffect(() => {
    if (!conflict) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        conflict.resolve('cancel')
        closeConflict()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [conflict, closeConflict])

  if (!conflict) return null
  const choose = (choice: ConflictChoice): void => {
    conflict.resolve(choice)
    closeConflict()
  }
  const shown = conflict.names.slice(0, MAX_LISTED)

  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
        <h2 id="conflict-title">Already exists at the destination</h2>
        <ul>
          {shown.map((name) => (
            <li key={name}>{name}</li>
          ))}
          {conflict.names.length > shown.length && <li>…and {conflict.names.length - shown.length} more</li>}
        </ul>
        <div className="dialog-actions">
          <button onClick={() => choose('cancel')}>Cancel</button>
          <button onClick={() => choose('skip')}>Skip existing</button>
          <button className="primary" onClick={() => choose('overwrite')}>
            Overwrite
          </button>
        </div>
      </div>
    </div>
  )
}
