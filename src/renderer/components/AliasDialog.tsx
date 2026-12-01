import { useState } from 'react'
import { validateAlias } from '../../shared/aliases'
import { describeError } from '../api'
import { useAliases } from '../state/aliases'
import { useUi, type AliasTarget } from '../state/ui'
import { aliasKey } from '../../shared/aliases'

function AliasForm({ target }: { readonly target: AliasTarget }) {
  const closeAlias = useUi((state) => state.closeAlias)
  const existing = useAliases((state) => state.byKey.get(aliasKey(target.bucket, target.prefix)))
  const { save, remove } = useAliases.getState()
  const [alias, setAlias] = useState(existing ?? '')
  const [problem, setProblem] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const check = validateAlias(alias)
  const canSave = check.ok && !saving && alias.trim() !== existing

  const submit = async (): Promise<void> => {
    setSaving(true)
    try {
      await save(target.bucket, target.prefix, alias)
      closeAlias()
    } catch (error) {
      setProblem(describeError(error).message)
      setSaving(false)
    }
  }

  return (
    <div className="overlay">
      <form
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="alias-title"
        onSubmit={(event) => {
          event.preventDefault()
          if (canSave) void submit()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') closeAlias()
        }}
      >
        <h2 id="alias-title">{existing ? 'Edit alias' : 'Set alias'}</h2>
        <p className="muted">
          Folder:{' '}
          <code>
            s3://{target.bucket}/{target.prefix}
          </code>
        </p>
        <label>
          Alias
          <input
            autoFocus
            value={alias}
            placeholder="e.g. DM"
            onChange={(event) => setAlias(event.target.value)}
            aria-invalid={alias !== '' && !check.ok}
          />
        </label>
        {alias !== '' && !check.ok && <p className="field-error">{check.reason}</p>}
        <p className="muted">Aliases are saved only on this computer, in your user settings. S3 is not changed.</p>
        {problem && (
          <p className="field-error" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          {existing && (
            <button
              type="button"
              className="danger"
              onClick={() => {
                void remove(target.bucket, target.prefix)
                closeAlias()
              }}
            >
              Remove alias
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={closeAlias}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!canSave}>
            Save
          </button>
        </div>
      </form>
    </div>
  )
}

export function AliasDialog() {
  const target = useUi((state) => state.aliasTarget)
  return target ? <AliasForm key={`${target.bucket}/${target.prefix}`} target={target} /> : null
}
