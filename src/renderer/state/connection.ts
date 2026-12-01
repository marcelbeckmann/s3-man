import { create } from 'zustand'
import type { Connection } from '../../shared/ipc'

const STORAGE_KEY = 's3man.connection'

interface ConnectionSettings {
  readonly profile: string
  readonly region: string
  readonly endpointUrl: string
}

const EMPTY: ConnectionSettings = { profile: '', region: '', endpointUrl: '' }

function load(): ConnectionSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return EMPTY
    const parsed = JSON.parse(raw) as Partial<ConnectionSettings>
    return {
      profile: typeof parsed.profile === 'string' ? parsed.profile : '',
      region: typeof parsed.region === 'string' ? parsed.region : '',
      endpointUrl: typeof parsed.endpointUrl === 'string' ? parsed.endpointUrl : '',
    }
  } catch {
    return EMPTY
  }
}

function save(settings: ConnectionSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Storage can be unavailable; settings then simply last for this session.
  }
}

interface ConnectionState extends ConnectionSettings {
  readonly update: (change: Partial<ConnectionSettings>) => void
}

export const useConnection = create<ConnectionState>((set, get) => ({
  ...load(),
  update: (change) => {
    const { profile, region, endpointUrl } = { ...get(), ...change }
    save({ profile, region, endpointUrl })
    set({ profile, region, endpointUrl })
  },
}))

/** Empty fields mean "use the CLI default", so they are left out of the request. */
export function currentConnection(): Connection {
  const { profile, region, endpointUrl } = useConnection.getState()
  return {
    ...(profile ? { profile } : {}),
    ...(region ? { region } : {}),
    ...(endpointUrl ? { endpointUrl } : {}),
  }
}
