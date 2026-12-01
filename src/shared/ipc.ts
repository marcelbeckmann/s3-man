import { z } from 'zod'
import type { AliasRecord } from './aliases'
import type { BucketListing, Entry, ListPage, TransferJob } from './types'

const MAX_PATH_LENGTH = 4096
const MAX_KEY_LENGTH = 1024

export const connectionSchema = z.object({
  profile: z.string().max(128).optional(),
  region: z.string().max(32).optional(),
  endpointUrl: z.string().max(2048).optional(),
})

const bucketSchema = z.string().min(3).max(63)
const prefixSchema = z.string().max(MAX_KEY_LENGTH)
const keySchema = z.string().min(1).max(MAX_KEY_LENGTH)
const localPathSchema = z.string().min(1).max(MAX_PATH_LENGTH)
const nameSchema = z.string().min(1).max(MAX_KEY_LENGTH)
const itemKindSchema = z.enum(['file', 'folder'])

export const listS3Schema = z.object({
  connection: connectionSchema,
  bucket: bucketSchema,
  prefix: prefixSchema,
  token: z.string().max(8192).optional(),
})

export const listAllS3Schema = z.object({ connection: connectionSchema, bucket: bucketSchema })

export const listBucketsSchema = z.object({ connection: connectionSchema })

export const localPathRequestSchema = z.object({ path: localPathSchema })

export const deleteS3Schema = z.object({
  connection: connectionSchema,
  bucket: bucketSchema,
  items: z
    .array(z.object({ kind: itemKindSchema, key: keySchema }))
    .min(1)
    .max(1000),
})

const conflictPolicySchema = z.enum(['overwrite', 'skip'])

export const uploadRequestSchema = z.object({
  direction: z.literal('upload'),
  connection: connectionSchema,
  bucket: bucketSchema,
  prefix: prefixSchema,
  items: z
    .array(z.object({ kind: itemKindSchema, name: nameSchema, path: localPathSchema }))
    .min(1)
    .max(1000),
  conflictPolicy: conflictPolicySchema,
})

export const downloadRequestSchema = z.object({
  direction: z.literal('download'),
  connection: connectionSchema,
  bucket: bucketSchema,
  localDir: localPathSchema,
  items: z
    .array(z.object({ kind: itemKindSchema, name: nameSchema, key: keySchema }))
    .min(1)
    .max(1000),
  conflictPolicy: conflictPolicySchema,
})

export const transferRequestSchema = z.discriminatedUnion('direction', [uploadRequestSchema, downloadRequestSchema])

export const duplicateRequestSchema = z.object({
  connection: connectionSchema,
  bucket: bucketSchema,
  prefix: z.string().min(1).max(MAX_KEY_LENGTH),
  destinationBucket: bucketSchema,
  destinationParentPrefix: prefixSchema,
  newName: nameSchema,
  allowMerge: z.boolean().default(false),
})

export const jobIdSchema = z.object({ id: z.string().uuid() })

export const openEditorSchema = z.object({ connection: connectionSchema, bucket: bucketSchema, key: keySchema })

export const editorSessionSchema = z.object({ sessionId: z.string().uuid() })

export const saveEditorSchema = z.object({
  sessionId: z.string().uuid(),
  content: z.string().max(16 * 1024 * 1024),
  force: z.boolean().default(false),
})

export const aliasSetSchema = z.object({
  bucket: bucketSchema,
  prefix: z.string().min(1).max(MAX_KEY_LENGTH),
  alias: z.string().max(MAX_KEY_LENGTH),
})

export const aliasRemoveSchema = z.object({ bucket: bucketSchema, prefix: z.string().min(1).max(MAX_KEY_LENGTH) })

export const profileSchema = z.object({ profile: z.string().min(1).max(128) })

export type Connection = z.infer<typeof connectionSchema>
export type TransferRequest = z.infer<typeof transferRequestSchema>
export type UploadRequest = z.infer<typeof uploadRequestSchema>
export type DownloadRequest = z.infer<typeof downloadRequestSchema>
export type DuplicateRequest = z.infer<typeof duplicateRequestSchema>
export type DeleteS3Request = z.infer<typeof deleteS3Schema>
export type OpenEditorRequest = z.infer<typeof openEditorSchema>
export type SaveEditorRequest = z.infer<typeof saveEditorSchema>

export interface DuplicatePreview {
  readonly destinationBucket: string
  readonly destinationPrefix: string
  readonly objects: number
  readonly bytes: number
  readonly destinationHasObjects: boolean
}

export interface EditorDocument {
  readonly bucket: string
  readonly key: string
  readonly content: string
  readonly etag: string
}

export type SaveResult = { readonly status: 'saved'; readonly etag: string } | { readonly status: 'conflict'; readonly remoteEtag: string }

/** Every IPC call resolves to this envelope, so the renderer never has to parse thrown errors. */
export type IpcResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: { readonly kind: string; readonly message: string } }

export interface S3ManApi {
  aliases: {
    list(): Promise<IpcResult<readonly AliasRecord[]>>
    set(request: z.input<typeof aliasSetSchema>): Promise<IpcResult<readonly AliasRecord[]>>
    remove(request: z.input<typeof aliasRemoveSchema>): Promise<IpcResult<readonly AliasRecord[]>>
  }
  profiles: {
    list(): Promise<IpcResult<readonly string[]>>
    ssoLogin(request: z.input<typeof profileSchema>): Promise<IpcResult<null>>
  }
  s3: {
    listBuckets(request: z.input<typeof listBucketsSchema>): Promise<IpcResult<readonly Entry[]>>
    list(request: z.input<typeof listS3Schema>): Promise<IpcResult<ListPage>>
    listAll(request: z.input<typeof listAllS3Schema>): Promise<IpcResult<BucketListing>>
    delete(request: z.input<typeof deleteS3Schema>): Promise<IpcResult<null>>
    previewDuplicate(request: z.input<typeof duplicateRequestSchema>): Promise<IpcResult<DuplicatePreview>>
    duplicate(request: z.input<typeof duplicateRequestSchema>): Promise<IpcResult<string>>
  }
  local: {
    roots(): Promise<IpcResult<readonly Entry[]>>
    list(request: z.input<typeof localPathRequestSchema>): Promise<IpcResult<readonly Entry[]>>
    parent(request: z.input<typeof localPathRequestSchema>): Promise<IpcResult<string>>
  }
  transfers: {
    findConflicts(request: z.input<typeof transferRequestSchema>): Promise<IpcResult<readonly string[]>>
    enqueue(request: z.input<typeof transferRequestSchema>): Promise<IpcResult<readonly string[]>>
    list(): Promise<IpcResult<readonly TransferJob[]>>
    cancel(request: z.input<typeof jobIdSchema>): Promise<IpcResult<null>>
    retry(request: z.input<typeof jobIdSchema>): Promise<IpcResult<null>>
    clearFinished(): Promise<IpcResult<null>>
    onChange(listener: (jobs: readonly TransferJob[]) => void): () => void
  }
  editor: {
    open(request: z.input<typeof openEditorSchema>): Promise<IpcResult<null>>
    load(request: z.input<typeof editorSessionSchema>): Promise<IpcResult<EditorDocument>>
    save(request: z.input<typeof saveEditorSchema>): Promise<IpcResult<SaveResult>>
    reload(request: z.input<typeof editorSessionSchema>): Promise<IpcResult<EditorDocument>>
    setDirty(request: { sessionId: string; dirty: boolean }): void
  }
}

export { IPC_CHANNELS } from './channels'
