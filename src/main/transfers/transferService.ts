import { isAbsolute, join } from 'node:path'
import { asFolderPrefix, validateBucketName, validateFolderName } from '../../shared/s3Paths'
import type { DownloadRequest, DuplicatePreview, DuplicateRequest, TransferRequest, UploadRequest } from '../../shared/ipc'
import { AwsError } from '../aws/awsRunner'
import { assertSafeLocalName } from '../local/names'
import type { S3Repository } from '../aws/s3Repository'
import type { TransferQueue, TransferTask } from './queue'

export interface TransferServiceDeps {
  readonly repository: S3Repository
  readonly queue: TransferQueue
  readonly localExists: (path: string) => Promise<boolean>
  readonly ensureDirectory: (path: string) => Promise<void>
}

export interface TransferService {
  findConflicts(request: TransferRequest): Promise<readonly string[]>
  enqueue(request: TransferRequest): Promise<readonly string[]>
  previewDuplicate(request: DuplicateRequest): Promise<DuplicatePreview>
  duplicate(request: DuplicateRequest): Promise<string>
}

interface PlannedItem {
  readonly name: string
  readonly label: string
  readonly task: TransferTask
  readonly exists: () => Promise<boolean>
}

function invalid(reason: string): AwsError {
  return new AwsError('invalid-input', reason)
}

const isNotFound = (error: unknown): boolean => (error as { kind?: unknown } | null)?.kind === 'not-found'

export function createTransferService(deps: TransferServiceDeps): TransferService {
  const { repository, queue, localExists, ensureDirectory } = deps

  const planUpload = (request: UploadRequest): readonly PlannedItem[] => {
    const parent = asFolderPrefix(request.prefix)
    return request.items.map((item) => {
      assertSafeLocalName(item.name)
      const destinationKey = `${parent}${item.name}`
      const target = `s3://${request.bucket}/${destinationKey}`
      if (item.kind === 'folder') {
        const folderKey = `${destinationKey}/`
        return {
          name: item.name,
          label: `Upload ${item.name}/ → ${target}/`,
          task: (signal) => repository.uploadFolder(request.connection, item.path, request.bucket, folderKey, signal),
          exists: () => repository.prefixHasObjects(request.connection, request.bucket, folderKey),
        }
      }
      return {
        name: item.name,
        label: `Upload ${item.name} → ${target}`,
        task: (signal) => repository.upload(request.connection, item.path, request.bucket, destinationKey, signal),
        exists: () =>
          repository.head(request.connection, request.bucket, destinationKey).then(
            () => true,
            (error: unknown) => {
              if (isNotFound(error)) return false
              throw error
            },
          ),
      }
    })
  }

  const planDownload = (request: DownloadRequest): readonly PlannedItem[] =>
    request.items.map((item) => {
      assertSafeLocalName(item.name)
      const destination = join(request.localDir, item.name)
      return {
        name: item.name,
        label: `Download ${item.name}${item.kind === 'folder' ? '/' : ''} → ${destination}`,
        task: (signal) =>
          item.kind === 'folder'
            ? repository.downloadFolder(request.connection, request.bucket, item.key, destination, signal)
            : repository.download(request.connection, request.bucket, item.key, destination, signal),
        exists: () => localExists(destination),
      }
    })

  const plan = (request: TransferRequest): readonly PlannedItem[] =>
    request.direction === 'upload' ? planUpload(request) : planDownload(request)

  const conflictNames = async (items: readonly PlannedItem[]): Promise<readonly string[]> => {
    const flags = await Promise.all(items.map((item) => item.exists()))
    return items.filter((_, index) => flags[index]).map((item) => item.name)
  }

  const findConflicts = async (request: TransferRequest): Promise<readonly string[]> => {
    if (request.direction === 'download') assertLocalDir(request.localDir)
    return conflictNames(plan(request))
  }

  const enqueue = async (request: TransferRequest): Promise<readonly string[]> => {
    const items = plan(request)
    if (request.direction === 'download') {
      assertLocalDir(request.localDir)
      await ensureDirectory(request.localDir)
    }
    const skipped = request.conflictPolicy === 'skip' ? new Set(await conflictNames(items)) : new Set<string>()
    return items.filter((item) => !skipped.has(item.name)).map((item) => queue.add(item.label, item.task))
  }

  const resolveDuplicate = (request: DuplicateRequest) => {
    const nameCheck = validateFolderName(request.newName)
    if (!nameCheck.ok) throw invalid(nameCheck.reason)
    for (const bucket of [request.bucket, request.destinationBucket]) {
      const bucketCheck = validateBucketName(bucket)
      if (!bucketCheck.ok) throw invalid(bucketCheck.reason)
    }
    const source = asFolderPrefix(request.prefix)
    const destinationPrefix = `${asFolderPrefix(request.destinationParentPrefix)}${request.newName}/`
    if (request.bucket === request.destinationBucket && destinationPrefix.startsWith(source)) {
      throw invalid('A folder cannot be duplicated into itself.')
    }
    return { source, destinationPrefix }
  }

  const previewDuplicate = async (request: DuplicateRequest): Promise<DuplicatePreview> => {
    const { source, destinationPrefix } = resolveDuplicate(request)
    const [summary, destinationHasObjects] = await Promise.all([
      repository.summarizePrefix(request.connection, request.bucket, source),
      repository.prefixHasObjects(request.connection, request.destinationBucket, destinationPrefix),
    ])
    return { destinationBucket: request.destinationBucket, destinationPrefix, ...summary, destinationHasObjects }
  }

  const duplicate = async (request: DuplicateRequest): Promise<string> => {
    const { source, destinationPrefix } = resolveDuplicate(request)
    const exists = await repository.prefixHasObjects(request.connection, request.destinationBucket, destinationPrefix)
    if (exists && !request.allowMerge) throw invalid('The destination folder already contains objects.')
    return queue.add(`Duplicate ${source} → s3://${request.destinationBucket}/${destinationPrefix}`, (signal) =>
      repository.copyPrefix(
        request.connection,
        { bucket: request.bucket, prefix: source },
        { bucket: request.destinationBucket, prefix: destinationPrefix },
        signal,
      ),
    )
  }

  return { findConflicts, enqueue, previewDuplicate, duplicate }
}

function assertLocalDir(path: string): void {
  if (!isAbsolute(path) || path.includes('\u0000')) throw invalid('The local folder must be an absolute path.')
}
