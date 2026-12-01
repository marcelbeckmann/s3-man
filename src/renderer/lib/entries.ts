import { aliasKey } from '../../shared/aliases'
import type { Entry } from '../../shared/types'

export type SortKey = 'name' | 'size' | 'modified'
export type SortDirection = 'asc' | 'desc'

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const
const KIBI = 1024
const ONE_DECIMAL_BELOW = 10

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes < KIBI) return `${bytes} B`
  let value = bytes
  let unit = 0
  while (value >= KIBI && unit < UNITS.length - 1) {
    value /= KIBI
    unit += 1
  }
  return `${value < ONE_DECIMAL_BELOW ? value.toFixed(1) : Math.round(value)} ${UNITS[unit]}`
}

export function formatDate(iso: string | undefined): string {
  if (!iso) return ''
  const time = Date.parse(iso)
  return Number.isNaN(time) ? '' : new Date(time).toLocaleString()
}

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const displayName = (entry: Entry): string => entry.alias ?? entry.name
const isContainer = (entry: Entry): boolean => entry.kind !== 'file'

function compareBy(key: SortKey, a: Entry, b: Entry): number {
  if (key === 'size') return (a.size ?? -1) - (b.size ?? -1)
  if (key === 'modified') return (Date.parse(a.modified ?? '') || 0) - (Date.parse(b.modified ?? '') || 0)
  return nameCollator.compare(displayName(a), displayName(b))
}

/** Folders and buckets always sort before files, regardless of direction. */
export function sortEntries(entries: readonly Entry[], key: SortKey, direction: SortDirection): readonly Entry[] {
  const sign = direction === 'asc' ? 1 : -1
  return [...entries].sort((a, b) => {
    if (isContainer(a) !== isContainer(b)) return isContainer(a) ? -1 : 1
    return sign * compareBy(key, a, b)
  })
}

export function filterEntries(entries: readonly Entry[], text: string): readonly Entry[] {
  const needle = text.trim().toLowerCase()
  return needle === ''
    ? entries
    : entries.filter((entry) => entry.name.toLowerCase().includes(needle) || (entry.alias ?? '').toLowerCase().includes(needle))
}

export function selectRange(order: readonly string[], anchor: string | undefined, target: string): readonly string[] {
  const from = anchor === undefined ? -1 : order.indexOf(anchor)
  const to = order.indexOf(target)
  if (from < 0 || to < 0) return [target]
  return order.slice(Math.min(from, to), Math.max(from, to) + 1)
}

export interface S3Crumb {
  readonly label: string
  readonly bucket: string | null
  readonly prefix: string
}

export function s3Breadcrumbs(
  bucket: string | null,
  prefix: string,
  aliasOf: (prefix: string) => string | undefined = () => undefined,
): readonly S3Crumb[] {
  const root: S3Crumb = { label: 'Buckets', bucket: null, prefix: '' }
  if (bucket === null) return [root]
  const segments = prefix.split('/').filter(Boolean)
  const levels = segments.map((segment, index): S3Crumb => {
    const levelPrefix = `${segments.slice(0, index + 1).join('/')}/`
    return { label: aliasOf(levelPrefix) ?? segment, bucket, prefix: levelPrefix }
  })
  return [root, { label: bucket, bucket, prefix: '' }, ...levels]
}

export interface LocalCrumb {
  readonly label: string
  readonly path: string
}

export function localBreadcrumbs(path: string): readonly LocalCrumb[] {
  if (path === '') return []
  const windows = /^[A-Za-z]:[\\/]/.test(path)
  const separator = windows ? '\\' : '/'
  const root = windows ? path.slice(0, 3).replace('/', '\\') : '/'
  const rest = path.slice(root.length).split(/[\\/]/).filter(Boolean)
  const crumbs = rest.map((label, index): LocalCrumb => ({
    label,
    path: `${root}${rest.slice(0, index + 1).join(separator)}`,
  }))
  return [{ label: root, path: root }, ...crumbs]
}

export interface SelectionState {
  readonly keys: ReadonlySet<string>
  readonly anchor: string | undefined
}

/** Drops selected keys that are no longer visible (e.g. hidden by the filter) so actions never touch unseen items. */
export function pruneSelection(selected: ReadonlySet<string>, visibleKeys: readonly string[], anchor: string | undefined): SelectionState {
  const visible = new Set(visibleKeys)
  const kept = [...selected].filter((key) => visible.has(key))
  if (kept.length === selected.size) return { keys: selected, anchor }
  return { keys: new Set(kept), anchor: anchor !== undefined && kept.includes(anchor) ? anchor : kept[0] }
}

/** Attaches local aliases to the folders of a bucket listing; returns the input itself when nothing applies. */
export function withAliases(entries: readonly Entry[], bucket: string | null, aliases: ReadonlyMap<string, string>): readonly Entry[] {
  if (bucket === null || aliases.size === 0) return entries
  return entries.map((entry) => {
    const alias = entry.kind === 'folder' ? aliases.get(aliasKey(bucket, entry.key)) : undefined
    return alias === undefined ? entry : { ...entry, alias }
  })
}
