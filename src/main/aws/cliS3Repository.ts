import { isAbsolute } from 'node:path'
import { asFolderPrefix, s3Uri, validateBucketName, validateKey } from '../../shared/s3Paths'
import type { AwsConnection, BucketListing, Entry, ListPage } from '../../shared/types'
import { AwsError, withSignal, type AwsRunner } from './awsRunner'
import type { ObjectHeaders, ObjectMeta, PrefixRef, PrefixSummary, S3Repository } from './s3Repository'

const LIST_PAGE_SIZE = '500'
/** Cap of the whole-bucket listing; above it the renderer falls back to per-folder loading. */
const LIST_ALL_MAX_ITEMS = '100000'
const QUIET = '--only-show-errors'

interface RawBucket {
  Name: string
  CreationDate?: string
}
interface RawObject {
  Key: string
  Size?: number
  LastModified?: string
  StorageClass?: string
  ETag?: string
}
interface RawListing {
  Buckets?: RawBucket[] | null
  Contents?: RawObject[] | null
  CommonPrefixes?: { Prefix: string }[] | null
  NextToken?: string | null
}
interface RawHead {
  ETag?: string
  ContentLength?: number
  LastModified?: string
  ContentType?: string
  CacheControl?: string
  ContentDisposition?: string
  ContentEncoding?: string
  ContentLanguage?: string
  Metadata?: Record<string, string>
  StorageClass?: string
}

const unquote = (etag: string | undefined): string => (etag ?? '').replace(/^"|"$/g, '')

function invalid(reason: string): AwsError {
  return new AwsError('invalid-input', reason)
}

function assertBucket(bucket: string): void {
  const check = validateBucketName(bucket)
  if (!check.ok) throw invalid(check.reason)
}

function assertKey(key: string): void {
  const check = validateKey(key)
  if (!check.ok) throw invalid(check.reason)
}

/** Returns the normalized folder prefix; the empty prefix (bucket root) is allowed. */
function folderPrefix(prefix: string): string {
  const folder = asFolderPrefix(prefix)
  if (folder !== '') assertKey(folder)
  return folder
}

/**
 * Local paths are positional CLI arguments: a relative path could start with "-" (read as an
 * option) or with "s3://" (turning the transfer into a bucket-to-bucket copy). Absolute paths cannot.
 */
function assertLocalPath(localPath: string): void {
  if (localPath === '' || localPath.includes('\u0000') || !isAbsolute(localPath)) {
    throw invalid('The local path must be absolute.')
  }
}

const DEFAULT_STORAGE_CLASS = 'STANDARD'

function headerFlags(headers: ObjectHeaders | undefined): readonly string[] {
  if (!headers) return []
  const metadata = headers.metadata && Object.keys(headers.metadata).length > 0 ? JSON.stringify(headers.metadata) : undefined
  return [
    ...(headers.contentType ? [`--content-type=${headers.contentType}`] : []),
    ...(headers.cacheControl ? [`--cache-control=${headers.cacheControl}`] : []),
    ...(headers.contentDisposition ? [`--content-disposition=${headers.contentDisposition}`] : []),
    ...(headers.contentEncoding ? [`--content-encoding=${headers.contentEncoding}`] : []),
    ...(headers.contentLanguage ? [`--content-language=${headers.contentLanguage}`] : []),
    ...(headers.storageClass && headers.storageClass !== DEFAULT_STORAGE_CLASS ? [`--storage-class=${headers.storageClass}`] : []),
    ...(metadata ? [`--metadata=${metadata}`] : []),
  ]
}

function folderEntry(prefix: string, parent: string): Entry {
  const name = prefix.slice(parent.length).replace(/\/$/, '')
  return { kind: 'folder', name, key: prefix }
}

function fileEntry(object: RawObject, parent: string): Entry {
  return {
    kind: 'file',
    name: object.Key.slice(parent.length),
    key: object.Key,
    size: object.Size ?? 0,
    ...(object.LastModified ? { modified: object.LastModified } : {}),
    ...(object.StorageClass ? { storageClass: object.StorageClass } : {}),
    ...(object.ETag ? { etag: unquote(object.ETag) } : {}),
  }
}

export function createCliS3Repository(aws: AwsRunner): S3Repository {
  const listBuckets = async (connection: AwsConnection): Promise<readonly Entry[]> => {
    const raw = (await aws.json(['s3api', 'list-buckets'], connection)) as RawListing
    return (raw.Buckets ?? []).map((bucket) => ({
      kind: 'bucket' as const,
      name: bucket.Name,
      key: bucket.Name,
      ...(bucket.CreationDate ? { modified: bucket.CreationDate } : {}),
    }))
  }

  // Values that come from S3 keys use the "--flag=value" form so a leading "-" is never read as an option.
  const list = async (connection: AwsConnection, bucket: string, prefix: string, token?: string): Promise<ListPage> => {
    assertBucket(bucket)
    const parent = folderPrefix(prefix)
    const args = [
      's3api',
      'list-objects-v2',
      '--bucket',
      bucket,
      `--prefix=${parent}`,
      '--delimiter',
      '/',
      '--max-items',
      LIST_PAGE_SIZE,
      ...(token ? [`--starting-token=${token}`] : []),
    ]
    const raw = (await aws.json(args, connection)) as RawListing
    const folders = (raw.CommonPrefixes ?? []).map((item) => folderEntry(item.Prefix, parent))
    const files = (raw.Contents ?? []).filter((item) => item.Key !== parent).map((item) => fileEntry(item, parent))
    return { entries: [...folders, ...files], ...(raw.NextToken ? { nextToken: raw.NextToken } : {}) }
  }

  const listAll = async (connection: AwsConnection, bucket: string): Promise<BucketListing> => {
    assertBucket(bucket)
    const args = ['s3api', 'list-objects-v2', '--bucket', bucket, '--max-items', LIST_ALL_MAX_ITEMS]
    const raw = (await aws.json(args, connection)) as RawListing
    return { objects: (raw.Contents ?? []).map((item) => fileEntry(item, '')), truncated: Boolean(raw.NextToken) }
  }

  const head = async (connection: AwsConnection, bucket: string, key: string): Promise<ObjectMeta> => {
    assertBucket(bucket)
    assertKey(key)
    const raw = (await aws.json(['s3api', 'head-object', '--bucket', bucket, `--key=${key}`], connection)) as RawHead
    return {
      etag: unquote(raw.ETag),
      size: raw.ContentLength ?? 0,
      modified: raw.LastModified ?? '',
      contentType: raw.ContentType ?? '',
      ...(raw.CacheControl ? { cacheControl: raw.CacheControl } : {}),
      ...(raw.ContentDisposition ? { contentDisposition: raw.ContentDisposition } : {}),
      ...(raw.ContentEncoding ? { contentEncoding: raw.ContentEncoding } : {}),
      ...(raw.ContentLanguage ? { contentLanguage: raw.ContentLanguage } : {}),
      ...(raw.Metadata && Object.keys(raw.Metadata).length > 0 ? { metadata: raw.Metadata } : {}),
      ...(raw.StorageClass ? { storageClass: raw.StorageClass } : {}),
    }
  }

  const download = async (
    connection: AwsConnection,
    bucket: string,
    key: string,
    localPath: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    assertBucket(bucket)
    assertKey(key)
    assertLocalPath(localPath)
    await aws(['s3', 'cp', s3Uri(bucket, key), localPath, QUIET], connection, ...withSignal(signal))
  }

  const upload = async (
    connection: AwsConnection,
    localPath: string,
    bucket: string,
    key: string,
    signal?: AbortSignal,
    headers?: ObjectHeaders,
  ): Promise<void> => {
    assertBucket(bucket)
    assertKey(key)
    assertLocalPath(localPath)
    await aws(['s3', 'cp', localPath, s3Uri(bucket, key), QUIET, ...headerFlags(headers)], connection, ...withSignal(signal))
  }

  const uploadFolder = async (
    connection: AwsConnection,
    localDir: string,
    bucket: string,
    prefix: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    assertBucket(bucket)
    assertLocalPath(localDir)
    const destination = folderPrefix(prefix)
    await aws(['s3', 'cp', localDir, s3Uri(bucket, destination), '--recursive', QUIET], connection, ...withSignal(signal))
  }

  const downloadFolder = async (
    connection: AwsConnection,
    bucket: string,
    prefix: string,
    localDir: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    assertBucket(bucket)
    assertLocalPath(localDir)
    const source = folderPrefix(prefix)
    await aws(['s3', 'cp', s3Uri(bucket, source), localDir, '--recursive', QUIET], connection, ...withSignal(signal))
  }

  const summarizePrefix = async (connection: AwsConnection, bucket: string, prefix: string): Promise<PrefixSummary> => {
    assertBucket(bucket)
    const args = ['s3api', 'list-objects-v2', '--bucket', bucket, `--prefix=${folderPrefix(prefix)}`, '--query', 'Contents[].Size']
    const raw = await aws.json(args, connection)
    const sizes = Array.isArray(raw) ? (raw as number[]) : []
    return { objects: sizes.length, bytes: sizes.reduce((sum, size) => sum + size, 0) }
  }

  const prefixHasObjects = async (connection: AwsConnection, bucket: string, prefix: string): Promise<boolean> => {
    assertBucket(bucket)
    const args = ['s3api', 'list-objects-v2', '--bucket', bucket, `--prefix=${folderPrefix(prefix)}`, '--max-items', '1']
    const raw = (await aws.json(args, connection)) as RawListing
    return (raw.Contents ?? []).length > 0
  }

  const copyPrefix = async (connection: AwsConnection, source: PrefixRef, destination: PrefixRef, signal?: AbortSignal): Promise<void> => {
    assertBucket(source.bucket)
    assertBucket(destination.bucket)
    const from = folderPrefix(source.prefix)
    const to = folderPrefix(destination.prefix)
    if (source.bucket === destination.bucket && to.startsWith(from)) {
      throw invalid('A folder cannot be copied into itself.')
    }
    await aws(
      ['s3', 'cp', s3Uri(source.bucket, from), s3Uri(destination.bucket, to), '--recursive', QUIET],
      connection,
      ...withSignal(signal),
    )
  }

  const deleteObject = async (connection: AwsConnection, bucket: string, key: string): Promise<void> => {
    assertBucket(bucket)
    assertKey(key)
    await aws(['s3', 'rm', s3Uri(bucket, key), QUIET], connection)
  }

  const deletePrefix = async (connection: AwsConnection, bucket: string, prefix: string): Promise<void> => {
    assertBucket(bucket)
    const folder = folderPrefix(prefix)
    if (folder === '') throw invalid('Refusing to delete an entire bucket.')
    await aws(['s3', 'rm', s3Uri(bucket, folder), '--recursive', QUIET], connection)
  }

  return {
    listBuckets,
    list,
    listAll,
    head,
    download,
    upload,
    uploadFolder,
    downloadFolder,
    summarizePrefix,
    prefixHasObjects,
    copyPrefix,
    deleteObject,
    deletePrefix,
  }
}
