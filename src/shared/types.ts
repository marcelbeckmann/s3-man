export type EntryKind = 'bucket' | 'folder' | 'file'

export interface Entry {
  readonly kind: EntryKind
  readonly name: string
  /** Full S3 key (or local absolute path); folders end with a separator for S3. */
  readonly key: string
  readonly size?: number
  readonly modified?: string
  readonly storageClass?: string
  readonly etag?: string
  /** Local display name for an S3 folder; never sent to S3. */
  readonly alias?: string
}

export interface ListPage {
  readonly entries: readonly Entry[]
  readonly nextToken?: string
}

/** Every object of a bucket (folder markers included); `truncated` means the listing hit the cap. */
export interface BucketListing {
  readonly objects: readonly Entry[]
  readonly truncated: boolean
}

export type AwsErrorKind = 'cli-missing' | 'auth-expired' | 'access-denied' | 'not-found' | 'invalid-input' | 'cancelled' | 'unknown'

export interface AwsConnection {
  readonly profile?: string
  readonly region?: string
  readonly endpointUrl?: string
}

export type TransferStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface TransferJob {
  readonly id: string
  readonly label: string
  readonly status: TransferStatus
  readonly error?: string
}
