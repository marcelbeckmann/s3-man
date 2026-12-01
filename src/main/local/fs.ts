import type { Dirent } from 'node:fs'
import { access, mkdir, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import type { Entry } from '../../shared/types'

const STAT_BATCH_SIZE = 128
const WINDOWS_DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export type LocalFsErrorKind = 'invalid-path' | 'not-found' | 'not-a-directory' | 'permission-denied' | 'unknown'

export class LocalFsError extends Error {
  readonly kind: LocalFsErrorKind

  constructor(kind: LocalFsErrorKind, message: string) {
    super(message)
    this.name = 'LocalFsError'
    this.kind = kind
  }
}

const ERRNO_KINDS: Readonly<Record<string, LocalFsErrorKind>> = {
  ENOENT: 'not-found',
  ENOTDIR: 'not-a-directory',
  EACCES: 'permission-denied',
  EPERM: 'permission-denied',
}

const ERROR_MESSAGES: Readonly<Record<LocalFsErrorKind, string>> = {
  'invalid-path': 'The path is not valid.',
  'not-found': 'The folder does not exist.',
  'not-a-directory': 'The path is not a folder.',
  'permission-denied': 'You do not have permission to open this folder.',
  unknown: 'The folder could not be read.',
}

function toLocalFsError(error: unknown): LocalFsError {
  const code = (error as { code?: unknown } | null)?.code
  const kind = (typeof code === 'string' ? ERRNO_KINDS[code] : undefined) ?? 'unknown'
  return new LocalFsError(kind, ERROR_MESSAGES[kind])
}

/**
 * Local paths are handed to the AWS CLI as positional arguments, so they must be
 * absolute: that rules out values starting with "-" (parsed as options) or "s3://".
 */
export function assertAbsolutePath(path: string): string {
  if (path === '' || path.includes('\u0000') || !isAbsolute(path)) {
    throw new LocalFsError('invalid-path', ERROR_MESSAGES['invalid-path'])
  }
  return normalize(path)
}

export function parentOf(path: string): string {
  return dirname(assertAbsolutePath(path))
}

async function toEntry(directory: string, dirent: Dirent): Promise<Entry> {
  const key = join(directory, dirent.name)
  try {
    const info = await stat(key)
    return info.isDirectory()
      ? { kind: 'folder', name: dirent.name, key, modified: info.mtime.toISOString() }
      : { kind: 'file', name: dirent.name, key, size: info.size, modified: info.mtime.toISOString() }
  } catch {
    // Broken symlinks or racing deletions must not hide the rest of the listing.
    return { kind: dirent.isDirectory() ? 'folder' : 'file', name: dirent.name, key }
  }
}

export async function listDirectory(directory: string): Promise<readonly Entry[]> {
  const safePath = assertAbsolutePath(directory)
  let dirents: Dirent[]
  try {
    dirents = await readdir(safePath, { withFileTypes: true })
  } catch (error) {
    throw toLocalFsError(error)
  }

  const entries: Entry[] = []
  for (let start = 0; start < dirents.length; start += STAT_BATCH_SIZE) {
    const batch = dirents.slice(start, start + STAT_BATCH_SIZE)
    entries.push(...(await Promise.all(batch.map((dirent) => toEntry(safePath, dirent)))))
  }
  return entries
}

async function existingWindowsDrives(): Promise<readonly string[]> {
  const candidates = [...WINDOWS_DRIVE_LETTERS].map((letter) => `${letter}:\\`)
  const present = await Promise.all(
    candidates.map((drive) =>
      access(drive).then(
        () => drive,
        () => undefined,
      ),
    ),
  )
  return present.filter((drive): drive is string => drive !== undefined)
}

export async function getRoots(): Promise<readonly Entry[]> {
  const home = homedir()
  const others = process.platform === 'win32' ? await existingWindowsDrives() : ['/']
  const paths = [home, ...others.filter((path) => path !== home)]
  return paths.map((path) => ({ kind: 'folder' as const, name: basename(path) || path, key: path }))
}

export async function ensureDirectory(directory: string): Promise<void> {
  const safePath = assertAbsolutePath(directory)
  try {
    await mkdir(safePath, { recursive: true })
  } catch (error) {
    throw toLocalFsError(error)
  }
}
