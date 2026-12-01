import { describe, expect, test } from 'vitest'
import {
  displayName,
  filterEntries,
  formatBytes,
  formatDate,
  localBreadcrumbs,
  pruneSelection,
  s3Breadcrumbs,
  selectRange,
  sortEntries,
  withAliases,
} from '../src/renderer/lib/entries'
import type { Entry } from '../src/shared/types'

const file = (name: string, size = 0, modified?: string): Entry => ({
  kind: 'file',
  name,
  key: name,
  size,
  ...(modified ? { modified } : {}),
})
const folder = (name: string): Entry => ({ kind: 'folder', name, key: `${name}/` })

describe('formatBytes', () => {
  test.each([
    [undefined, ''],
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [10 * 1024 * 1024, '10 MB'],
    [5 * 1024 ** 3, '5.0 GB'],
  ])('%s -> %j', (input, expected) => {
    expect(formatBytes(input)).toBe(expected)
  })
})

describe('formatDate', () => {
  test('formats valid ISO dates and tolerates missing or invalid ones', () => {
    expect(formatDate('2026-02-02T10:00:00Z')).not.toBe('')
    expect(formatDate(undefined)).toBe('')
    expect(formatDate('not a date')).toBe('')
  })
})

describe('sortEntries', () => {
  const entries = [file('b.txt', 5), folder('zeta'), file('a.txt', 20), folder('alpha'), file('file10.txt'), file('file2.txt')]

  test('puts folders first and sorts names naturally', () => {
    expect(sortEntries(entries, 'name', 'asc').map((e) => e.name)).toEqual(['alpha', 'zeta', 'a.txt', 'b.txt', 'file2.txt', 'file10.txt'])
  })

  test('keeps folders first in descending order too', () => {
    expect(sortEntries(entries, 'name', 'desc').map((e) => e.name)).toEqual(['zeta', 'alpha', 'file10.txt', 'file2.txt', 'b.txt', 'a.txt'])
  })

  test('sorts by size and by modification time', () => {
    expect(
      sortEntries(entries, 'size', 'desc')
        .filter((e) => e.kind === 'file')
        .map((e) => e.name)[0],
    ).toBe('a.txt')
    const dated = [file('old', 0, '2020-01-01T00:00:00Z'), file('new', 0, '2026-01-01T00:00:00Z'), file('none')]
    expect(sortEntries(dated, 'modified', 'desc').map((e) => e.name)).toEqual(['new', 'old', 'none'])
  })

  test('does not mutate its input', () => {
    const copy = [...entries]
    sortEntries(entries, 'name', 'asc')
    expect(entries).toEqual(copy)
  })
})

describe('filterEntries', () => {
  test('matches case-insensitively and returns everything for an empty filter', () => {
    const entries = [file('Report.PDF'), file('notes.txt')]
    expect(filterEntries(entries, 'pdf').map((e) => e.name)).toEqual(['Report.PDF'])
    expect(filterEntries(entries, '  ')).toEqual(entries)
  })
})

describe('selectRange', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  test('selects inclusively in either direction', () => {
    expect(selectRange(order, 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(selectRange(order, 'd', 'b')).toEqual(['b', 'c', 'd'])
  })
  test('falls back to the target when the anchor is unknown', () => {
    expect(selectRange(order, 'zzz', 'c')).toEqual(['c'])
    expect(selectRange(order, undefined, 'c')).toEqual(['c'])
  })
})

describe('s3Breadcrumbs', () => {
  test('lists buckets, bucket and each folder level', () => {
    expect(s3Breadcrumbs('bkt', 'a/b/')).toEqual([
      { label: 'Buckets', bucket: null, prefix: '' },
      { label: 'bkt', bucket: 'bkt', prefix: '' },
      { label: 'a', bucket: 'bkt', prefix: 'a/' },
      { label: 'b', bucket: 'bkt', prefix: 'a/b/' },
    ])
  })
  test('shows only the root when no bucket is open', () => {
    expect(s3Breadcrumbs(null, '')).toEqual([{ label: 'Buckets', bucket: null, prefix: '' }])
  })
})

describe('localBreadcrumbs', () => {
  test('splits POSIX paths', () => {
    expect(localBreadcrumbs('/Users/me/docs')).toEqual([
      { label: '/', path: '/' },
      { label: 'Users', path: '/Users' },
      { label: 'me', path: '/Users/me' },
      { label: 'docs', path: '/Users/me/docs' },
    ])
  })
  test('splits Windows paths', () => {
    expect(localBreadcrumbs('C:\\Users\\me')).toEqual([
      { label: 'C:\\', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'me', path: 'C:\\Users\\me' },
    ])
  })
  test('handles the root and empty paths', () => {
    expect(localBreadcrumbs('/')).toEqual([{ label: '/', path: '/' }])
    expect(localBreadcrumbs('')).toEqual([])
  })
})

describe('pruneSelection', () => {
  test('keeps only selected keys that are still visible', () => {
    const result = pruneSelection(new Set(['a', 'b', 'c']), ['a', 'c', 'd'], 'b')
    expect([...result.keys]).toEqual(['a', 'c'])
    expect(result.anchor).toBe('a')
  })

  test('keeps the anchor when it is still selected and visible', () => {
    expect(pruneSelection(new Set(['a', 'b']), ['a', 'b'], 'b').anchor).toBe('b')
  })

  test('returns the same selection untouched when nothing is hidden', () => {
    const selected = new Set(['a'])
    expect(pruneSelection(selected, ['a', 'b'], 'a').keys).toBe(selected)
  })

  test('returns an empty selection with no anchor when everything is hidden', () => {
    const result = pruneSelection(new Set(['a']), ['x'], 'a')
    expect(result.keys.size).toBe(0)
    expect(result.anchor).toBeUndefined()
  })
})

describe('aliases in listings', () => {
  const aliases = new Map([['bkt/5c68f64a/', 'DM']])
  const entries: Entry[] = [folder('5c68f64a'), folder('other'), file('5c68f64a.txt')]

  test('withAliases adds the alias to matching folders only', () => {
    const result = withAliases(entries, 'bkt', aliases)

    expect(result[0]).toMatchObject({ key: '5c68f64a/', alias: 'DM' })
    expect(result[1]?.alias).toBeUndefined()
    expect(result[2]?.alias).toBeUndefined()
  })

  test('withAliases leaves entries untouched outside a bucket or without aliases', () => {
    expect(withAliases(entries, null, aliases)).toBe(entries)
    expect(withAliases(entries, 'bkt', new Map())).toBe(entries)
  })

  test('withAliases does not mutate its input', () => {
    withAliases(entries, 'bkt', aliases)
    expect(entries[0]?.alias).toBeUndefined()
  })

  test('displayName prefers the alias', () => {
    expect(displayName({ ...folder('5c68f64a'), alias: 'DM' })).toBe('DM')
    expect(displayName(folder('plain'))).toBe('plain')
  })

  test('filtering matches the alias as well as the real name', () => {
    const aliased = withAliases(entries, 'bkt', aliases)
    expect(filterEntries(aliased, 'dm').map((e) => e.name)).toEqual(['5c68f64a'])
    expect(filterEntries(aliased, '5c68').map((e) => e.name)).toEqual(['5c68f64a', '5c68f64a.txt'])
  })

  test('sorting uses the alias, so "DM" sorts under D rather than under the UUID', () => {
    const list: Entry[] = [{ ...folder('5c68f64a'), alias: 'DM' }, folder('Zebra'), folder('Alpha')]
    expect(sortEntries(list, 'name', 'asc').map(displayName)).toEqual(['Alpha', 'DM', 'Zebra'])
  })

  test('breadcrumbs show the alias of each folder level', () => {
    const crumbs = s3Breadcrumbs('bkt', 'clients/5c68f64a/', (prefix) => (prefix === 'clients/5c68f64a/' ? 'DM' : undefined))
    expect(crumbs.map((c) => c.label)).toEqual(['Buckets', 'bkt', 'clients', 'DM'])
  })
})
