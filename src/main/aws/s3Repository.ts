import type { AwsConnection, BucketListing, Entry, ListPage } from '../../shared/types'

export interface PrefixRef {
  readonly bucket: string
  readonly prefix: string
}

/** Headers worth preserving when an object is rewritten; `aws s3 cp` would otherwise reset them. */
export interface ObjectHeaders {
  readonly contentType?: string
  readonly cacheControl?: string
  readonly contentDisposition?: string
  readonly contentEncoding?: string
  readonly contentLanguage?: string
  readonly metadata?: Readonly<Record<string, string>>
  readonly storageClass?: string
}

export interface ObjectMeta extends ObjectHeaders {
  readonly etag: string
  readonly size: number
  readonly modified: string
  readonly contentType: string
}

export interface PrefixSummary {
  readonly objects: number
  readonly bytes: number
}

export interface S3Repository {
  listBuckets(connection: AwsConnection): Promise<readonly Entry[]>
  list(connection: AwsConnection, bucket: string, prefix: string, token?: string): Promise<ListPage>
  listAll(connection: AwsConnection, bucket: string): Promise<BucketListing>
  head(connection: AwsConnection, bucket: string, key: string): Promise<ObjectMeta>
  download(connection: AwsConnection, bucket: string, key: string, localPath: string, signal?: AbortSignal): Promise<void>
  upload(
    connection: AwsConnection,
    localPath: string,
    bucket: string,
    key: string,
    signal?: AbortSignal,
    headers?: ObjectHeaders,
  ): Promise<void>
  uploadFolder(connection: AwsConnection, localDir: string, bucket: string, prefix: string, signal?: AbortSignal): Promise<void>
  downloadFolder(connection: AwsConnection, bucket: string, prefix: string, localDir: string, signal?: AbortSignal): Promise<void>
  summarizePrefix(connection: AwsConnection, bucket: string, prefix: string): Promise<PrefixSummary>
  prefixHasObjects(connection: AwsConnection, bucket: string, prefix: string): Promise<boolean>
  copyPrefix(connection: AwsConnection, source: PrefixRef, destination: PrefixRef, signal?: AbortSignal): Promise<void>
  deleteObject(connection: AwsConnection, bucket: string, key: string): Promise<void>
  deletePrefix(connection: AwsConnection, bucket: string, prefix: string): Promise<void>
}
