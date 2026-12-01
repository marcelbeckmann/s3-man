import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { validateAlias, type AliasRecord } from '../../shared/aliases'
import { asFolderPrefix, parentPrefix, validateBucketName, validateKey } from '../../shared/s3Paths'
import { AwsError } from '../aws/awsRunner'
import type { ErrorLogger } from '../ipc/handler'

const FILE_VERSION = 1

const fileSchema = z.object({
  version: z.literal(FILE_VERSION),
  aliases: z.array(z.object({ bucket: z.string(), prefix: z.string(), alias: z.string() })),
})

export interface AliasStore {
  list(): Promise<readonly AliasRecord[]>
  set(record: AliasRecord): Promise<readonly AliasRecord[]>
  remove(bucket: string, prefix: string): Promise<readonly AliasRecord[]>
}

export interface AliasStoreOptions {
  readonly filePath: string
  readonly logger: ErrorLogger
}

function invalid(reason: string): AwsError {
  return new AwsError('invalid-input', reason)
}

const sameFolder = (record: AliasRecord, bucket: string, prefix: string): boolean => record.bucket === bucket && record.prefix === prefix

const byLocation = (a: AliasRecord, b: AliasRecord): number =>
  a.bucket === b.bucket ? a.prefix.localeCompare(b.prefix) : a.bucket.localeCompare(b.bucket)

function normalize(record: AliasRecord): AliasRecord {
  const bucketCheck = validateBucketName(record.bucket)
  if (!bucketCheck.ok) throw invalid(bucketCheck.reason)
  const prefix = asFolderPrefix(record.prefix)
  if (prefix === '' || prefix === '/') throw invalid('Only folders can have an alias, not the bucket itself.')
  const keyCheck = validateKey(prefix)
  if (!keyCheck.ok) throw invalid(keyCheck.reason)
  const aliasCheck = validateAlias(record.alias)
  if (!aliasCheck.ok) throw invalid(aliasCheck.reason)
  return { bucket: record.bucket, prefix, alias: record.alias.trim() }
}

function assertUniqueAmongSiblings(existing: readonly AliasRecord[], next: AliasRecord): void {
  const parent = parentPrefix(next.prefix)
  const taken = existing.some(
    (record) =>
      record.bucket === next.bucket &&
      !sameFolder(record, next.bucket, next.prefix) &&
      parentPrefix(record.prefix) === parent &&
      record.alias.toLowerCase() === next.alias.toLowerCase(),
  )
  if (taken) throw invalid(`Another folder in the same location already uses the alias "${next.alias}".`)
}

export function createAliasStore(options: AliasStoreOptions): AliasStore {
  const { filePath, logger } = options
  let cache: readonly AliasRecord[] | undefined
  let chain: Promise<unknown> = Promise.resolve()

  const quarantine = async (reason: unknown): Promise<void> => {
    logger.error('The alias config could not be read; keeping a backup and starting empty', reason)
    try {
      await rename(filePath, `${filePath}.corrupt-${Date.now()}`)
    } catch (error) {
      logger.error('Could not back up the unreadable alias config', error)
    }
  }

  const load = async (): Promise<readonly AliasRecord[]> => {
    if (cache) return cache
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return (cache = [])
      throw error
    }
    try {
      cache = [...fileSchema.parse(JSON.parse(raw)).aliases].sort(byLocation)
    } catch (error) {
      await quarantine(error)
      cache = []
    }
    return cache
  }

  const writeAtomically = async (aliases: readonly AliasRecord[]): Promise<void> => {
    const temporary = `${filePath}.${process.pid}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify({ version: FILE_VERSION, aliases }, null, 2)}\n`, 'utf8')
      await rename(temporary, filePath)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  /** Every operation runs after the previous one, so concurrent updates cannot overwrite each other. */
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = chain.then(task, task)
    chain = result.catch(() => undefined)
    return result
  }

  const mutate = (change: (current: readonly AliasRecord[]) => readonly AliasRecord[]): Promise<readonly AliasRecord[]> =>
    enqueue(async () => {
      const next = [...change(await load())].sort(byLocation)
      await writeAtomically(next)
      cache = next
      return next
    })

  return {
    list: () => enqueue(load),
    set: async (record) => {
      const next = normalize(record)
      return mutate((current) => {
        assertUniqueAmongSiblings(current, next)
        return [...current.filter((existing) => !sameFolder(existing, next.bucket, next.prefix)), next]
      })
    },
    remove: async (bucket, prefix) => {
      const folder = asFolderPrefix(prefix)
      return mutate((current) => current.filter((existing) => !sameFolder(existing, bucket, folder)))
    },
  }
}
