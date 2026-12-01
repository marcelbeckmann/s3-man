import { describe, expect, test, vi } from 'vitest'
import { AwsError } from '../src/main/aws/awsRunner'
import type { S3Repository } from '../src/main/aws/s3Repository'
import { createTransferQueue } from '../src/main/transfers/queue'
import { createTransferService } from '../src/main/transfers/transferService'
import type { DownloadRequest, DuplicateRequest, UploadRequest } from '../src/shared/ipc'

const connection = { profile: 'dev' }
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function fakeRepo(overrides: Partial<Record<keyof S3Repository, unknown>> = {}): S3Repository {
  const base = {
    listBuckets: vi.fn(),
    list: vi.fn(),
    listAll: vi.fn(),
    head: vi.fn().mockRejectedValue(new AwsError('not-found', 'nf')),
    download: vi.fn().mockResolvedValue(undefined),
    upload: vi.fn().mockResolvedValue(undefined),
    uploadFolder: vi.fn().mockResolvedValue(undefined),
    downloadFolder: vi.fn().mockResolvedValue(undefined),
    summarizePrefix: vi.fn().mockResolvedValue({ objects: 3, bytes: 30 }),
    prefixHasObjects: vi.fn().mockResolvedValue(false),
    copyPrefix: vi.fn().mockResolvedValue(undefined),
    deleteObject: vi.fn().mockResolvedValue(undefined),
    deletePrefix: vi.fn().mockResolvedValue(undefined),
  }
  return { ...base, ...overrides } as unknown as S3Repository
}

function setup(repoOverrides: Partial<Record<keyof S3Repository, unknown>> = {}, existingLocal: readonly string[] = []) {
  const repo = fakeRepo(repoOverrides)
  const queue = createTransferQueue({ concurrency: 10, onChange: () => undefined })
  const ensureDirectory = vi.fn().mockResolvedValue(undefined)
  const service = createTransferService({
    repository: repo,
    queue,
    localExists: async (path) => existingLocal.includes(path),
    ensureDirectory,
  })
  return { repo, queue, service, ensureDirectory }
}

const upload = (overrides: Partial<UploadRequest> = {}): UploadRequest => ({
  direction: 'upload',
  connection,
  bucket: 'bkt',
  prefix: 'inbox',
  items: [
    { kind: 'file', name: 'a.txt', path: '/home/u/a.txt' },
    { kind: 'folder', name: 'docs', path: '/home/u/docs' },
  ],
  conflictPolicy: 'overwrite',
  ...overrides,
})

const download = (overrides: Partial<DownloadRequest> = {}): DownloadRequest => ({
  direction: 'download',
  connection,
  bucket: 'bkt',
  localDir: '/home/u/dl',
  items: [
    { kind: 'file', name: 'a.txt', key: 'inbox/a.txt' },
    { kind: 'folder', name: 'docs', key: 'inbox/docs/' },
  ],
  conflictPolicy: 'overwrite',
  ...overrides,
})

describe('enqueue uploads', () => {
  test('uploads files and folders under the destination prefix', async () => {
    const { repo, service } = setup()

    const ids = await service.enqueue(upload())
    await flush()

    expect(ids).toHaveLength(2)
    expect(repo.upload).toHaveBeenCalledWith(connection, '/home/u/a.txt', 'bkt', 'inbox/a.txt', expect.any(AbortSignal))
    expect(repo.uploadFolder).toHaveBeenCalledWith(connection, '/home/u/docs', 'bkt', 'inbox/docs/', expect.any(AbortSignal))
  })

  test('uploads to the bucket root when the prefix is empty', async () => {
    const { repo, service } = setup()
    await service.enqueue(upload({ prefix: '', items: [{ kind: 'file', name: 'a.txt', path: '/home/u/a.txt' }] }))
    await flush()
    expect(repo.upload).toHaveBeenCalledWith(connection, '/home/u/a.txt', 'bkt', 'a.txt', expect.any(AbortSignal))
  })

  test('skip policy leaves out items that already exist remotely', async () => {
    const { repo, service } = setup({ head: vi.fn().mockResolvedValue({ etag: 'e' }), prefixHasObjects: vi.fn().mockResolvedValue(false) })

    const ids = await service.enqueue(upload({ conflictPolicy: 'skip' }))
    await flush()

    expect(ids).toHaveLength(1)
    expect(repo.upload).not.toHaveBeenCalled()
    expect(repo.uploadFolder).toHaveBeenCalledTimes(1)
  })

  test.each(['../evil', 'a/b', '..', '', 'x\\y'])('rejects the unsafe item name %j', async (name) => {
    const { repo, service } = setup()
    await expect(service.enqueue(upload({ items: [{ kind: 'file', name, path: '/home/u/a.txt' }] }))).rejects.toMatchObject({
      kind: 'invalid-input',
    })
    expect(repo.upload).not.toHaveBeenCalled()
  })
})

describe('enqueue downloads', () => {
  test('downloads files and folders into the local directory', async () => {
    const { repo, service, ensureDirectory } = setup()

    await service.enqueue(download())
    await flush()

    expect(ensureDirectory).toHaveBeenCalledWith('/home/u/dl')
    expect(repo.download).toHaveBeenCalledWith(connection, 'bkt', 'inbox/a.txt', '/home/u/dl/a.txt', expect.any(AbortSignal))
    expect(repo.downloadFolder).toHaveBeenCalledWith(connection, 'bkt', 'inbox/docs/', '/home/u/dl/docs', expect.any(AbortSignal))
  })

  test('skip policy leaves out items that already exist locally', async () => {
    const { repo, service } = setup({}, ['/home/u/dl/a.txt'])

    const ids = await service.enqueue(download({ conflictPolicy: 'skip' }))
    await flush()

    expect(ids).toHaveLength(1)
    expect(repo.download).not.toHaveBeenCalled()
  })

  test('rejects a relative local directory', async () => {
    const { service } = setup()
    await expect(service.enqueue(download({ localDir: 'relative' }))).rejects.toMatchObject({ kind: 'invalid-input' })
  })
})

describe('findConflicts', () => {
  test('reports names that exist at the destination for uploads', async () => {
    const { service } = setup({ head: vi.fn().mockResolvedValue({ etag: 'e' }), prefixHasObjects: vi.fn().mockResolvedValue(true) })
    expect(await service.findConflicts(upload())).toEqual(['a.txt', 'docs'])
  })

  test('reports nothing when the destination is free', async () => {
    const { service } = setup()
    expect(await service.findConflicts(upload())).toEqual([])
  })

  test('reports names that exist locally for downloads', async () => {
    const { service } = setup({}, ['/home/u/dl/docs'])
    expect(await service.findConflicts(download())).toEqual(['docs'])
  })

  test('propagates unexpected errors such as access denied', async () => {
    const { service } = setup({ head: vi.fn().mockRejectedValue(new AwsError('access-denied', 'denied')) })
    await expect(service.findConflicts(upload())).rejects.toMatchObject({ kind: 'access-denied' })
  })
})

const duplicate = (overrides: Partial<DuplicateRequest> = {}): DuplicateRequest => ({
  connection,
  bucket: 'bkt',
  prefix: 'reports/2026/',
  destinationBucket: 'bkt',
  destinationParentPrefix: 'reports/',
  newName: '2026-copy',
  allowMerge: false,
  ...overrides,
})

describe('folder duplication', () => {
  test('previews object count, size and destination state', async () => {
    const { repo, service } = setup()

    const preview = await service.previewDuplicate(duplicate())

    expect(preview).toEqual({
      destinationBucket: 'bkt',
      destinationPrefix: 'reports/2026-copy/',
      objects: 3,
      bytes: 30,
      destinationHasObjects: false,
    })
    expect(repo.summarizePrefix).toHaveBeenCalledWith(connection, 'bkt', 'reports/2026/')
    expect(repo.prefixHasObjects).toHaveBeenCalledWith(connection, 'bkt', 'reports/2026-copy/')
  })

  test('queues a server-side copy to the new name', async () => {
    const { repo, service } = setup()

    const id = await service.duplicate(duplicate())
    await flush()

    expect(id).toEqual(expect.any(String))
    expect(repo.copyPrefix).toHaveBeenCalledWith(
      connection,
      { bucket: 'bkt', prefix: 'reports/2026/' },
      { bucket: 'bkt', prefix: 'reports/2026-copy/' },
      expect.any(AbortSignal),
    )
  })

  test('can duplicate into another bucket at the root', async () => {
    const { repo, service } = setup()
    await service.duplicate(duplicate({ destinationBucket: 'other-bkt', destinationParentPrefix: '' }))
    await flush()
    expect(repo.copyPrefix).toHaveBeenCalledWith(
      connection,
      expect.anything(),
      { bucket: 'other-bkt', prefix: '2026-copy/' },
      expect.any(AbortSignal),
    )
  })

  test('refuses to merge into an existing destination unless allowed', async () => {
    const { repo, service } = setup({ prefixHasObjects: vi.fn().mockResolvedValue(true) })

    await expect(service.duplicate(duplicate())).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(repo.copyPrefix).not.toHaveBeenCalled()

    await service.duplicate(duplicate({ allowMerge: true }))
    await flush()
    expect(repo.copyPrefix).toHaveBeenCalledTimes(1)
  })

  test.each(['', 'a/b', '..', '.', 'bad\u0000name'])('rejects the invalid new name %j', async (newName) => {
    const { repo, service } = setup()
    await expect(service.duplicate(duplicate({ newName }))).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(repo.copyPrefix).not.toHaveBeenCalled()
  })

  test('rejects duplicating a folder into itself before anything is queued', async () => {
    const { repo, service, queue } = setup()

    await expect(service.duplicate(duplicate({ destinationParentPrefix: 'reports/2026/' }))).rejects.toMatchObject({
      kind: 'invalid-input',
    })

    expect(repo.copyPrefix).not.toHaveBeenCalled()
    expect(queue.snapshot()).toHaveLength(0)
  })
})
