import type { Entry } from '../../shared/types'
import { entriesAt, type BucketIndex } from './bucketIndex'
import { filterEntries, sortEntries, type SortDirection, type SortKey } from './entries'

export interface TreeRow {
  readonly entry: Entry
  /** 0 for the rows of the current folder, +1 for every level of expansion below it. */
  readonly depth: number
}

export interface TreeOptions {
  readonly index: BucketIndex
  /** The current folder; its direct children are the depth-0 rows. */
  readonly rootPrefix: string
  /** Keys of the expanded folders. */
  readonly expanded: ReadonlySet<string>
  readonly sortKey: SortKey
  readonly direction: SortDirection
  readonly filter: string
  /** Applied to every level, e.g. to attach local aliases. */
  readonly decorate?: (entries: readonly Entry[]) => readonly Entry[]
}

/**
 * The visible rows of the folder tree, in display order. Sorting applies per level, so children
 * stay under their parent. With a filter, a row stays when it matches or when something below it
 * (in an expanded folder) matches, so a deep match keeps its path.
 */
export function flattenTree(options: TreeOptions): readonly TreeRow[] {
  const { index, expanded, sortKey, direction, filter, decorate } = options
  const filtering = filter.trim() !== ''

  const level = (prefix: string, depth: number): TreeRow[] => {
    const entries = decorate ? decorate(entriesAt(index, prefix)) : entriesAt(index, prefix)
    const rows: TreeRow[] = []
    for (const entry of sortEntries(entries, sortKey, direction)) {
      const children = entry.kind === 'folder' && expanded.has(entry.key) ? level(entry.key, depth + 1) : []
      if (filtering && children.length === 0 && filterEntries([entry], filter).length === 0) continue
      rows.push({ entry, depth }, ...children)
    }
    return rows
  }

  return level(options.rootPrefix, 0)
}

/** Drops every selected item that lies inside another selected folder, so nothing is processed twice. */
export function withoutNestedItems(items: readonly Entry[]): readonly Entry[] {
  const folders = items.filter((item) => item.kind === 'folder').map((item) => item.key)
  return items.filter((item) => !folders.some((folder) => folder !== item.key && item.key.startsWith(folder)))
}
