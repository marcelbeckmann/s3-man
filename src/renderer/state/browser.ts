import { create } from 'zustand'
import type { Entry } from '../../shared/types'
import { api, call, describeError } from '../api'
import { buildIndex, connectionKey, entriesAt, type BucketIndex } from '../lib/bucketIndex'
import { pruneSelection } from '../lib/entries'
import { currentConnection } from './connection'

export type Side = 's3' | 'local'

interface PaneBase {
  readonly entries: readonly Entry[]
  readonly loading: boolean
  readonly error: { readonly kind: string; readonly message: string } | null
  readonly selected: ReadonlySet<string>
  readonly anchor: string | undefined
}

export interface S3Pane extends PaneBase {
  readonly bucket: string | null
  readonly prefix: string
  readonly nextToken: string | undefined
}

export interface LocalPane extends PaneBase {
  readonly path: string
}

export type IndexStatus = 'loading' | 'ready' | 'too-large' | 'failed'

/** The whole-bucket index of the bucket being browsed (see docs/superpowers/specs/2026-12-01-bucket-index-design.md). */
export interface S3IndexState {
  readonly bucket: string
  /** `connectionKey` of the connection the index was built with. */
  readonly connection: string
  readonly status: IndexStatus
  readonly folders?: BucketIndex
}

const emptyBase: PaneBase = { entries: [], loading: false, error: null, selected: new Set(), anchor: undefined }

interface BrowserState {
  readonly s3: S3Pane
  readonly local: LocalPane
  readonly s3Index: S3IndexState | null
  /** Expanded tree folders per bucket, remembered while the app is open. */
  readonly expanded: ReadonlyMap<string, ReadonlySet<string>>
  readonly toggleExpanded: (folderKey: string) => void
  readonly s3OnLeft: boolean
  readonly setSelection: (side: Side, keys: ReadonlySet<string>, anchor: string | undefined) => void
  readonly openS3: (bucket: string | null, prefix: string) => Promise<void>
  readonly refreshS3: () => Promise<void>
  readonly loadMoreS3: () => Promise<void>
  readonly openLocal: (path: string) => Promise<void>
  readonly refreshLocal: () => Promise<void>
  readonly localUp: () => Promise<void>
  readonly initLocal: () => Promise<void>
  readonly swapSides: () => void
}

const requestCounters: Record<Side, number> = { s3: 0, local: 0 }
/** Identifies the latest index build; results of older builds are dropped. */
let indexGeneration = 0
const SWAP_STORAGE_KEY = 's3man.s3OnLeft'

function loadSwap(): boolean {
  try {
    return window.localStorage.getItem(SWAP_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

export const useBrowser = create<BrowserState>((set, get) => {
  /** Ignores responses of superseded requests so fast navigation never shows stale entries. */
  const guarded = (side: Side): { isCurrent: () => boolean } => {
    requestCounters[side] += 1
    const mine = requestCounters[side]
    return { isCurrent: () => requestCounters[side] === mine }
  }

  const fail = (side: Side, error: unknown): void => {
    const described = describeError(error)
    set((state) => ({ [side]: { ...state[side], loading: false, error: described } }) as Partial<BrowserState>)
  }

  /** Lists the whole bucket in the background; failures are silent and leave per-folder loading in place. */
  const startIndex = (bucket: string): void => {
    indexGeneration += 1
    const mine = indexGeneration
    const connection = currentConnection()
    const key = connectionKey(connection)
    set({ s3Index: { bucket, connection: key, status: 'loading' } })
    void (async () => {
      let next: S3IndexState
      try {
        const listing = await call(api().s3.listAll({ connection, bucket }))
        next = listing.truncated
          ? { bucket, connection: key, status: 'too-large' }
          : { bucket, connection: key, status: 'ready', folders: buildIndex(listing.objects) }
      } catch {
        next = { bucket, connection: key, status: 'failed' }
      }
      if (mine !== indexGeneration) return
      set({ s3Index: next })
      const { s3 } = get()
      if (next.status !== 'ready' || !next.folders || s3.bucket !== bucket || connectionKey(currentConnection()) !== key) return
      guarded('s3') // an in-flight per-folder response must not overwrite the complete listing
      const entries = entriesAt(next.folders, s3.prefix)
      const selection = pruneSelection(s3.selected, entries.map((entry) => entry.key), s3.anchor)
      set((state) => ({
        s3: { ...state.s3, loading: false, error: null, entries, nextToken: undefined, selected: selection.keys, anchor: selection.anchor },
      }))
    })()
  }

  const openS3 = async (bucket: string | null, prefix: string): Promise<void> => {
    const { isCurrent } = guarded('s3')
    // The index is reused only when moving inside the bucket that is already open; opening a bucket
    // from the bucket list always reads it afresh.
    const index = get().s3Index
    const usable =
      bucket !== null && index !== null && index.bucket === bucket && get().s3.bucket === bucket && index.connection === connectionKey(currentConnection())
    if (usable && index.status === 'ready' && index.folders) {
      const entries = entriesAt(index.folders, prefix)
      set((state) => ({
        s3: { ...state.s3, bucket, prefix, loading: false, error: null, entries, nextToken: undefined, selected: new Set(), anchor: undefined },
      }))
      return
    }
    set((state) => ({
      s3: {
        ...state.s3,
        bucket,
        prefix,
        loading: true,
        error: null,
        entries: [],
        nextToken: undefined,
        selected: new Set(),
        anchor: undefined,
      },
    }))
    if (bucket !== null && !usable) startIndex(bucket)
    try {
      const connection = currentConnection()
      const page =
        bucket === null
          ? { entries: await call(api().s3.listBuckets({ connection })), nextToken: undefined }
          : await call(api().s3.list({ connection, bucket, prefix }))
      if (!isCurrent()) return
      set((state) => ({ s3: { ...state.s3, loading: false, entries: page.entries, nextToken: page.nextToken } }))
    } catch (error) {
      if (isCurrent()) fail('s3', error)
    }
  }

  const loadMoreS3 = async (): Promise<void> => {
    const { s3 } = get()
    if (s3.bucket === null || s3.nextToken === undefined || s3.loading) return
    const { isCurrent } = guarded('s3')
    set((state) => ({ s3: { ...state.s3, loading: true } }))
    try {
      const page = await call(api().s3.list({ connection: currentConnection(), bucket: s3.bucket, prefix: s3.prefix, token: s3.nextToken }))
      if (!isCurrent()) return
      set((state) => ({ s3: { ...state.s3, loading: false, entries: [...state.s3.entries, ...page.entries], nextToken: page.nextToken } }))
    } catch (error) {
      if (isCurrent()) fail('s3', error)
    }
  }

  const openLocal = async (path: string): Promise<void> => {
    const { isCurrent } = guarded('local')
    set((state) => ({ local: { ...state.local, path, loading: true, error: null, selected: new Set(), anchor: undefined } }))
    try {
      const entries = await call(api().local.list({ path }))
      if (!isCurrent()) return
      set((state) => ({ local: { ...state.local, loading: false, entries } }))
    } catch (error) {
      if (isCurrent()) fail('local', error)
    }
  }

  return {
    s3: { ...emptyBase, bucket: null, prefix: '', nextToken: undefined },
    local: { ...emptyBase, path: '' },
    s3Index: null,
    expanded: new Map(),
    toggleExpanded: (folderKey) => {
      const { s3, expanded } = get()
      if (s3.bucket === null) return
      const next = new Set(expanded.get(s3.bucket))
      if (next.has(folderKey)) next.delete(folderKey)
      else next.add(folderKey)
      set({ expanded: new Map(expanded).set(s3.bucket, next) })
    },
    s3OnLeft: loadSwap(),
    setSelection: (side, keys, anchor) => set((state) => ({ [side]: { ...state[side], selected: keys, anchor } }) as Partial<BrowserState>),
    openS3,
    refreshS3: () => {
      if (get().s3.bucket !== null) {
        // Refresh follows every change the app makes to a bucket: drop the index and read it again.
        indexGeneration += 1
        set({ s3Index: null })
      }
      return openS3(get().s3.bucket, get().s3.prefix)
    },
    loadMoreS3,
    openLocal,
    refreshLocal: () => openLocal(get().local.path),
    localUp: async () => {
      const { path } = get().local
      if (path === '') return
      try {
        await openLocal(await call(api().local.parent({ path })))
      } catch (error) {
        fail('local', error)
      }
    },
    initLocal: async () => {
      try {
        const [home] = await call(api().local.roots())
        if (home) await openLocal(home.key)
      } catch (error) {
        fail('local', error)
      }
    },
    swapSides: () => {
      const next = !get().s3OnLeft
      try {
        window.localStorage.setItem(SWAP_STORAGE_KEY, String(next))
      } catch {
        // Layout preference is a convenience only.
      }
      set({ s3OnLeft: next })
    },
  }
})
