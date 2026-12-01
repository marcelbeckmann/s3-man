import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { assertAbsolutePath, ensureDirectory, getRoots, listDirectory, LocalFsError, parentOf } from '../src/main/local/fs'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 's3man-fs-'))
})

afterEach(async () => {
  await chmod(root, 0o755).catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

describe('listDirectory', () => {
  test('lists files and folders with absolute keys, sizes and modification times', async () => {
    await mkdir(join(root, 'sub'))
    await writeFile(join(root, 'a.txt'), 'hello')

    const entries = await listDirectory(root)

    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]))
    expect(byName['sub']).toMatchObject({ kind: 'folder', key: join(root, 'sub') })
    expect(byName['a.txt']).toMatchObject({ kind: 'file', key: join(root, 'a.txt'), size: 5 })
    expect(Date.parse(byName['a.txt']!.modified!)).not.toBeNaN()
  })

  test('includes dotfiles', async () => {
    await writeFile(join(root, '.env'), 'x')
    expect((await listDirectory(root)).map((entry) => entry.name)).toContain('.env')
  })

  test('returns an empty list for an empty directory', async () => {
    expect(await listDirectory(root)).toEqual([])
  })

  test('reports a symlink to a directory as a folder', async () => {
    await mkdir(join(root, 'real'))
    await symlink(join(root, 'real'), join(root, 'link'))

    const entries = await listDirectory(root)

    expect(entries.find((entry) => entry.name === 'link')).toMatchObject({ kind: 'folder' })
  })

  test('keeps a broken symlink visible as a file without failing the whole listing', async () => {
    await symlink(join(root, 'missing-target'), join(root, 'dangling'))
    await writeFile(join(root, 'ok.txt'), 'x')

    const entries = await listDirectory(root)

    expect(entries.map((entry) => entry.name).sort()).toEqual(['dangling', 'ok.txt'])
    expect(entries.find((entry) => entry.name === 'dangling')).toMatchObject({ kind: 'file' })
  })

  test('handles directories with more entries than one stat batch', async () => {
    await Promise.all(Array.from({ length: 300 }, (_, index) => writeFile(join(root, `f${index}.txt`), 'x')))

    expect(await listDirectory(root)).toHaveLength(300)
  })

  test('throws not-found for a missing directory', async () => {
    await expect(listDirectory(join(root, 'nope'))).rejects.toMatchObject({ kind: 'not-found' })
  })

  test('throws not-a-directory for a file path', async () => {
    await writeFile(join(root, 'f.txt'), 'x')
    await expect(listDirectory(join(root, 'f.txt'))).rejects.toMatchObject({ kind: 'not-a-directory' })
  })

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'throws permission-denied for an unreadable directory',
    async () => {
      await mkdir(join(root, 'locked'))
      await chmod(join(root, 'locked'), 0o000)

      await expect(listDirectory(join(root, 'locked'))).rejects.toMatchObject({ kind: 'permission-denied' })
    },
  )
})

describe('assertAbsolutePath', () => {
  test('returns the normalized absolute path', () => {
    expect(assertAbsolutePath(join(root, 'a', '..', 'b'))).toBe(join(root, 'b'))
  })

  test.each(['', 'relative/path', '-rf', './x', '~/x'])('rejects %j', (value) => {
    expect(() => assertAbsolutePath(value)).toThrow(LocalFsError)
    try {
      assertAbsolutePath(value)
    } catch (error) {
      expect(error).toMatchObject({ kind: 'invalid-path' })
    }
  })

  test('rejects paths containing NUL bytes', () => {
    expect(() => assertAbsolutePath(`${root}/a\u0000b`)).toThrow(LocalFsError)
  })
})

describe('parentOf', () => {
  test('returns the parent directory', () => {
    expect(parentOf(join(root, 'a', 'b'))).toBe(join(root, 'a'))
  })

  test('returns the root for the root', () => {
    const top = parentOf(root).split('/')[0] === '' ? '/' : parentOf(root)
    expect(parentOf(top)).toBe(top)
  })
})

describe('getRoots', () => {
  test('lists the home directory first and only existing absolute paths', async () => {
    const roots = await getRoots()

    expect(roots.length).toBeGreaterThan(0)
    expect(roots[0]).toMatchObject({ kind: 'folder' })
    for (const entry of roots) expect(() => assertAbsolutePath(entry.key)).not.toThrow()
  })
})

describe('ensureDirectory', () => {
  test('creates nested directories and is idempotent', async () => {
    const target = join(root, 'a', 'b', 'c')

    await ensureDirectory(target)
    await ensureDirectory(target)

    expect(await listDirectory(join(root, 'a', 'b'))).toMatchObject([{ name: 'c', kind: 'folder' }])
  })

  test('rejects relative paths', async () => {
    await expect(ensureDirectory('relative/dir')).rejects.toMatchObject({ kind: 'invalid-path' })
  })
})
