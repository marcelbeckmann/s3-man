import { create } from 'zustand'
import { aliasKey, type AliasRecord } from '../../shared/aliases'
import { api, call, describeError } from '../api'
import { useUi } from './ui'

function indexByKey(records: readonly AliasRecord[]): ReadonlyMap<string, string> {
  return new Map(records.map((record) => [aliasKey(record.bucket, record.prefix), record.alias]))
}

interface AliasesState {
  readonly records: readonly AliasRecord[]
  readonly byKey: ReadonlyMap<string, string>
  readonly load: () => Promise<void>
  /** Rejects with an ApiError so the dialog can show why the alias was refused. */
  readonly save: (bucket: string, prefix: string, alias: string) => Promise<void>
  readonly remove: (bucket: string, prefix: string) => Promise<void>
}

export const useAliases = create<AliasesState>((set) => {
  const apply = (records: readonly AliasRecord[]): void => set({ records, byKey: indexByKey(records) })
  return {
    records: [],
    byKey: new Map(),
    load: async () => {
      try {
        apply(await call(api().aliases.list()))
      } catch (error) {
        useUi.getState().notify('error', `Aliases could not be loaded. ${describeError(error).message}`)
      }
    },
    save: async (bucket, prefix, alias) => apply(await call(api().aliases.set({ bucket, prefix, alias }))),
    remove: async (bucket, prefix) => {
      try {
        apply(await call(api().aliases.remove({ bucket, prefix })))
      } catch (error) {
        useUi.getState().notify('error', describeError(error).message)
      }
    },
  }
})
