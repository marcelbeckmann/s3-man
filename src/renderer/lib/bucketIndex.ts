import { asFolderPrefix, parentPrefix } from '../../shared/s3Paths'
import type { Connection } from '../../shared/ipc'
import type { Entry } from '../../shared/types'

/** Folder prefix (`''` = bucket root, otherwise ending in `/`) → the entries `list` would return for it. */
export type BucketIndex = ReadonlyMap<string, readonly Entry[]>

/**
 * Turns a flat object listing into per-folder entries that match a delimiter listing: folders first
 * (in first-seen order), then files. Folder markers (keys ending in "/") create their folder but are
 * not listed as files, and every ancestor prefix exists even when it holds no direct object.
 */
export function buildIndex(objects: readonly Entry[]): BucketIndex {
  const folders = new Map<string, Map<string, Entry>>([['', new Map()]])
  const files = new Map<string, Entry[]>([['', []]])

  const ensure = (prefix: string): void => {
    if (!folders.has(prefix)) {
      folders.set(prefix, new Map())
      files.set(prefix, [])
    }
  }

  for (const object of objects) {
    const key = object.key
    let parent = ''
    let slash = key.indexOf('/', parent.length)
    while (slash >= 0) {
      const folder = key.slice(0, slash + 1)
      ensure(folder)
      if (!folders.get(parent)!.has(folder)) {
        folders.get(parent)!.set(folder, { kind: 'folder', name: folder.slice(parent.length, -1), key: folder })
      }
      parent = folder
      slash = key.indexOf('/', parent.length)
    }
    const name = key.slice(parent.length)
    if (name !== '') files.get(parent)!.push({ ...object, name })
  }

  const index = new Map<string, readonly Entry[]>()
  for (const [prefix, children] of folders) index.set(prefix, [...children.values(), ...files.get(prefix)!])
  return index
}

export function entriesAt(index: BucketIndex, prefix: string): readonly Entry[] {
  return index.get(asFolderPrefix(prefix)) ?? []
}

/** Finds an entry anywhere in the bucket by its full key (a folder key ends in "/"). */
export function findEntry(index: BucketIndex, key: string): Entry | undefined {
  const folder = key.endsWith('/')
  const parent = folder ? parentPrefix(key) : key.slice(0, key.lastIndexOf('/') + 1)
  return entriesAt(index, parent).find((entry) => entry.key === key)
}

/** Stable identity of a connection; an unset field and an empty one mean the same ("CLI default"). */
export function connectionKey(connection: Connection): string {
  return JSON.stringify([connection.profile ?? '', connection.region ?? '', connection.endpointUrl ?? ''])
}
