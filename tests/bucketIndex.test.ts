import { describe, expect, test } from 'vitest'
import { buildIndex, connectionKey, entriesAt, findEntry } from '../src/renderer/lib/bucketIndex'
import { flattenTree, withoutNestedItems, type TreeOptions } from '../src/renderer/lib/folderTree'
import type { Entry } from '../src/shared/types'

const object = (key: string, size = 1): Entry => ({ kind: 'file', name: key, key, size })
const names = (entries: readonly Entry[]): string[] => entries.map((e) => `${e.kind === 'folder' ? 'd' : 'f'}:${e.name}`)

describe('buildIndex', () => {
  test('builds the root and nested folders like a delimiter listing', () => {
    const index = buildIndex([object('reports/2026/a.txt'), object('reports/2026/sub/b.json'), object('top.txt')])

    expect(names(entriesAt(index, ''))).toEqual(['d:reports', 'f:top.txt'])
    expect(entriesAt(index, 'reports/')).toEqual([{ kind: 'folder', name: '2026', key: 'reports/2026/' }])
    expect(entriesAt(index, 'reports/2026')).toEqual([
      { kind: 'folder', name: 'sub', key: 'reports/2026/sub/' },
      { kind: 'file', name: 'a.txt', key: 'reports/2026/a.txt', size: 1 },
    ])
  })

  test('keeps file metadata and uses the name relative to the folder', () => {
    const full: Entry = { kind: 'file', name: 'x/y.txt', key: 'x/y.txt', size: 5, modified: 'm', storageClass: 'GLACIER', etag: 'e' }
    expect(entriesAt(buildIndex([full]), 'x/')).toEqual([{ ...full, name: 'y.txt' }])
  })

  test('puts folders before files, folders in first-seen order', () => {
    const index = buildIndex([object('b.txt'), object('z/1'), object('a/1'), object('a.txt')])
    expect(names(entriesAt(index, ''))).toEqual(['d:z', 'd:a', 'f:b.txt', 'f:a.txt'])
  })

  test('a folder marker creates the folder but is not listed as a file', () => {
    const index = buildIndex([object('empty/', 0), object('x/', 0), object('x/y.txt')])

    expect(names(entriesAt(index, ''))).toEqual(['d:empty', 'd:x'])
    expect(entriesAt(index, 'empty/')).toEqual([])
    expect(index.has('empty/')).toBe(true)
    expect(names(entriesAt(index, 'x/'))).toEqual(['f:y.txt'])
  })

  test('empty path segments follow S3 delimiter semantics', () => {
    const index = buildIndex([object('a//b.txt')])

    expect(entriesAt(index, 'a/')).toEqual([{ kind: 'folder', name: '', key: 'a//' }])
    expect(names(entriesAt(index, 'a//'))).toEqual(['f:b.txt'])
  })

  test('an unknown prefix has no entries and an empty bucket has an empty root', () => {
    expect(entriesAt(buildIndex([]), 'nope/')).toEqual([])
    expect(entriesAt(buildIndex([]), '')).toEqual([])
  })
})

describe('findEntry', () => {
  const index = buildIndex([object('a/b/c.txt'), object('top.txt'), object('x//y.txt')])

  test('finds files and folders at any depth by key', () => {
    expect(findEntry(index, 'a/b/c.txt')).toMatchObject({ kind: 'file', name: 'c.txt' })
    expect(findEntry(index, 'a/b/')).toMatchObject({ kind: 'folder', name: 'b' })
    expect(findEntry(index, 'a/')).toMatchObject({ kind: 'folder', name: 'a' })
    expect(findEntry(index, 'top.txt')).toMatchObject({ kind: 'file' })
    expect(findEntry(index, 'x//')).toMatchObject({ kind: 'folder', name: '' })
  })

  test('returns undefined for keys that are not in the bucket', () => {
    expect(findEntry(index, 'a/nope.txt')).toBeUndefined()
    expect(findEntry(index, 'nope/')).toBeUndefined()
  })
})

describe('connectionKey', () => {
  test('distinguishes profile, region and endpoint', () => {
    expect(connectionKey({})).toBe(connectionKey({ profile: '' }))
    const keys = [{}, { profile: 'a' }, { profile: 'a', region: 'eu-central-1' }, { endpointUrl: 'http://x' }].map(connectionKey)
    expect(new Set(keys).size).toBe(4)
  })
})

describe('flattenTree', () => {
  const index = buildIndex([
    object('notes/n.txt', 7),
    object('reports/2025/old.csv', 9),
    object('reports/2026/a.txt', 2),
    object('reports/2026/sub/b.json', 3),
    object('reports/summary.md', 4),
    object('top.txt', 1),
  ])
  const base: TreeOptions = { index, rootPrefix: '', expanded: new Set(), sortKey: 'name', direction: 'asc', filter: '' }
  const keys = (options: Partial<TreeOptions>) => flattenTree({ ...base, ...options }).map((row) => `${row.depth}:${row.entry.name}`)

  test('shows only the current folder when nothing is expanded', () => {
    expect(keys({})).toEqual(['0:notes', '0:reports', '0:top.txt'])
  })

  test('expanded folders show their children indented below them', () => {
    expect(keys({ expanded: new Set(['reports/', 'reports/2026/']) })).toEqual([
      '0:notes',
      '0:reports',
      '1:2025',
      '1:2026',
      '2:sub',
      '2:a.txt',
      '1:summary.md',
      '0:top.txt',
    ])
  })

  test('is rooted at the given prefix', () => {
    expect(keys({ rootPrefix: 'reports/', expanded: new Set(['reports/2025/']) })).toEqual(['0:2025', '1:old.csv', '0:2026', '0:summary.md'])
  })

  test('sorts each level on its own and keeps children under their parent', () => {
    expect(keys({ sortKey: 'size', direction: 'desc', expanded: new Set(['reports/']) })).toEqual([
      '0:notes',
      '0:reports',
      '1:2025',
      '1:2026',
      '1:summary.md',
      '0:top.txt',
    ])
  })

  test('a filter keeps matching rows and the expanded folders that lead to them', () => {
    const expanded = new Set(['reports/', 'reports/2026/'])
    expect(keys({ expanded, filter: 'sub' })).toEqual(['0:reports', '1:2026', '2:sub'])
    expect(keys({ expanded, filter: 'b.json' })).toEqual([])
    expect(keys({ expanded, filter: 'a.txt' })).toEqual(['0:reports', '1:2026', '2:a.txt'])
    expect(keys({ expanded, filter: 'zzz' })).toEqual([])
  })

  test('a folder that is not expanded is not searched', () => {
    expect(keys({ filter: 'old.csv' })).toEqual([])
  })

  test('decorate is applied on every level', () => {
    const rows = flattenTree({
      ...base,
      expanded: new Set(['reports/']),
      decorate: (entries) => entries.map((e) => (e.key === 'reports/2026/' ? { ...e, alias: 'Y26' } : e)),
    })
    expect(rows.find((row) => row.entry.key === 'reports/2026/')?.entry.alias).toBe('Y26')
  })
})

describe('withoutNestedItems', () => {
  test('drops items inside a selected folder, keeps unrelated ones', () => {
    const folder: Entry = { kind: 'folder', name: 'reports', key: 'reports/' }
    const inner = object('reports/a.txt')
    const innerFolder: Entry = { kind: 'folder', name: '2026', key: 'reports/2026/' }
    const other = object('reportsX/a.txt')
    expect(withoutNestedItems([folder, inner, innerFolder, other])).toEqual([folder, other])
  })

  test('keeps everything when no folder is selected', () => {
    const items = [object('a.txt'), object('b/c.txt')]
    expect(withoutNestedItems(items)).toEqual(items)
  })
})
