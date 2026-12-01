import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createAliasStore } from '../src/main/aliases/aliasStore'

let dir: string
let filePath: string
const logger = () => ({ error: vi.fn() })
const uuid = '5c68f64a-0288-4fb4-a4f0-faa25b3dcdf0'

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 's3man-alias-'))
  filePath = join(dir, 'aliases.json')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('aliasStore', () => {
  test('starts empty when no config file exists', async () => {
    expect(await createAliasStore({ filePath, logger: logger() }).list()).toEqual([])
  })

  test('saves an alias for a folder and normalizes the prefix', async () => {
    const store = createAliasStore({ filePath, logger: logger() })

    const list = await store.set({ bucket: 'bkt', prefix: `clients/${uuid}`, alias: '  DM  ' })

    expect(list).toEqual([{ bucket: 'bkt', prefix: `clients/${uuid}/`, alias: 'DM' }])
  })

  test('persists to disk and is read back by a new instance', async () => {
    await createAliasStore({ filePath, logger: logger() }).set({ bucket: 'bkt', prefix: `${uuid}/`, alias: 'DM' })

    const reloaded = await createAliasStore({ filePath, logger: logger() }).list()

    expect(reloaded).toEqual([{ bucket: 'bkt', prefix: `${uuid}/`, alias: 'DM' }])
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({ version: 1, aliases: reloaded })
  })

  test('replaces the alias of a folder that already has one', async () => {
    const store = createAliasStore({ filePath, logger: logger() })
    await store.set({ bucket: 'bkt', prefix: 'a/', alias: 'One' })

    expect(await store.set({ bucket: 'bkt', prefix: 'a/', alias: 'Two' })).toEqual([{ bucket: 'bkt', prefix: 'a/', alias: 'Two' }])
  })

  test('removes an alias and leaves the others', async () => {
    const store = createAliasStore({ filePath, logger: logger() })
    await store.set({ bucket: 'bkt', prefix: 'a/', alias: 'A' })
    await store.set({ bucket: 'bkt', prefix: 'b/', alias: 'B' })

    expect(await store.remove('bkt', 'a')).toEqual([{ bucket: 'bkt', prefix: 'b/', alias: 'B' }])
    expect(await store.remove('bkt', 'does-not-exist/')).toEqual([{ bucket: 'bkt', prefix: 'b/', alias: 'B' }])
  })

  test.each(['', '   ', 'x'.repeat(101), 'bad\u0000name', 'line\nbreak'])('rejects the invalid alias %j', async (alias) => {
    const store = createAliasStore({ filePath, logger: logger() })
    await expect(store.set({ bucket: 'bkt', prefix: 'a/', alias })).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(await store.list()).toEqual([])
  })

  test('rejects the bucket root, invalid buckets and over-long prefixes', async () => {
    const store = createAliasStore({ filePath, logger: logger() })
    await expect(store.set({ bucket: 'bkt', prefix: '', alias: 'Root' })).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(store.set({ bucket: 'Bad Bucket', prefix: 'a/', alias: 'X' })).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(store.set({ bucket: 'bkt', prefix: 'x'.repeat(1100), alias: 'X' })).rejects.toMatchObject({ kind: 'invalid-input' })
  })

  test('rejects an alias already used by a sibling folder, ignoring case', async () => {
    const store = createAliasStore({ filePath, logger: logger() })
    await store.set({ bucket: 'bkt', prefix: 'clients/a/', alias: 'DM' })

    await expect(store.set({ bucket: 'bkt', prefix: 'clients/b/', alias: 'dm' })).rejects.toMatchObject({ kind: 'invalid-input' })
  })

  test('allows the same alias in a different parent folder or bucket, and re-saving its own alias', async () => {
    const store = createAliasStore({ filePath, logger: logger() })
    await store.set({ bucket: 'bkt', prefix: 'clients/a/', alias: 'DM' })

    await store.set({ bucket: 'bkt', prefix: 'other/a/', alias: 'DM' })
    await store.set({ bucket: 'other-bkt', prefix: 'clients/a/', alias: 'DM' })
    expect(await store.set({ bucket: 'bkt', prefix: 'clients/a/', alias: 'DM' })).toHaveLength(3)
  })

  test('keeps the list sorted for stable output', async () => {
    const store = createAliasStore({ filePath, logger: logger() })
    await store.set({ bucket: 'zzz', prefix: 'a/', alias: '1' })
    await store.set({ bucket: 'aaa', prefix: 'b/', alias: '2' })
    await store.set({ bucket: 'aaa', prefix: 'a/', alias: '3' })

    expect((await store.list()).map((r) => `${r.bucket}/${r.prefix}`)).toEqual(['aaa/a/', 'aaa/b/', 'zzz/a/'])
  })

  test('writes atomically and leaves no temp files behind', async () => {
    const store = createAliasStore({ filePath, logger: logger() })
    await store.set({ bucket: 'bkt', prefix: 'a/', alias: 'A' })

    expect(await readdir(dir)).toEqual(['aliases.json'])
  })

  test('concurrent updates are all applied', async () => {
    const store = createAliasStore({ filePath, logger: logger() })

    await Promise.all(Array.from({ length: 10 }, (_, i) => store.set({ bucket: 'bkt', prefix: `f${i}/`, alias: `A${i}` })))

    expect(await store.list()).toHaveLength(10)
    expect(await createAliasStore({ filePath, logger: logger() }).list()).toHaveLength(10)
  })

  test('backs up an unreadable config instead of overwriting it, then starts empty', async () => {
    await writeFile(filePath, '{ this is not json')
    const log = logger()
    const store = createAliasStore({ filePath, logger: log })

    expect(await store.list()).toEqual([])
    const files = await readdir(dir)
    expect(files.some((name) => name.startsWith('aliases.json.corrupt-'))).toBe(true)
    expect(log.error).toHaveBeenCalled()
  })

  test('treats a config with an unknown version or bad shape as unreadable and keeps a backup', async () => {
    await writeFile(filePath, JSON.stringify({ version: 2, aliases: [] }))
    expect(await createAliasStore({ filePath, logger: logger() }).list()).toEqual([])
    expect((await readdir(dir)).some((name) => name.includes('.corrupt-'))).toBe(true)
  })

  test('a failed write rejects and keeps the previous state', async () => {
    const store = createAliasStore({ filePath: join(dir, 'missing-dir', 'aliases.json'), logger: logger() })
    await expect(store.set({ bucket: 'bkt', prefix: 'a/', alias: 'A' })).rejects.toBeInstanceOf(Error)
    expect(await store.list()).toEqual([])
  })
})
