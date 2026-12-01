import { useEffect, useState } from 'react'
import { api, call, describeError } from '../api'
import { useBrowser } from '../state/browser'
import { useConnection } from '../state/connection'
import { useUi } from '../state/ui'

export function TopBar() {
  const { profile, region, endpointUrl, update } = useConnection()
  const swapSides = useBrowser((state) => state.swapSides)
  const [profiles, setProfiles] = useState<readonly string[]>([])
  const [regionDraft, setRegionDraft] = useState(region)
  const [endpointDraft, setEndpointDraft] = useState(endpointUrl)
  const [advanced, setAdvanced] = useState(Boolean(endpointUrl))

  useEffect(() => {
    call(api().profiles.list()).then(setProfiles, (error: unknown) => useUi.getState().notify('error', describeError(error).message))
  }, [])

  const reload = (): void => {
    void useBrowser.getState().openS3(null, '')
  }

  const apply = (): void => {
    const next = { region: regionDraft.trim(), endpointUrl: endpointDraft.trim() }
    if (next.region === region && next.endpointUrl === endpointUrl) return
    update(next)
    reload()
  }

  return (
    <header className="topbar">
      <h1>S3 Man</h1>
      <label>
        Profile
        <select
          value={profile}
          onChange={(event) => {
            update({ profile: event.target.value })
            reload()
          }}
        >
          <option value="">(default)</option>
          {profiles.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Region
        <input
          value={regionDraft}
          placeholder="profile default"
          onChange={(event) => setRegionDraft(event.target.value)}
          onBlur={apply}
          onKeyDown={(event) => {
            if (event.key === 'Enter') apply()
          }}
        />
      </label>
      <button onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}>
        Advanced
      </button>
      {advanced && (
        <label>
          Endpoint URL
          <input
            value={endpointDraft}
            placeholder="e.g. http://localhost:4566"
            onChange={(event) => setEndpointDraft(event.target.value)}
            onBlur={apply}
            onKeyDown={(event) => {
              if (event.key === 'Enter') apply()
            }}
          />
        </label>
      )}
      <span className="spacer" />
      <button onClick={() => useUi.getState().setAliasManagerOpen(true)} title="Manage local names for S3 folders">
        Aliases
      </button>
      <button onClick={swapSides} title="Swap the S3 and local panes">
        ⇄ Swap panes
      </button>
    </header>
  )
}
