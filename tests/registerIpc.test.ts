import { describe, expect, test, vi } from 'vitest'
import { IPC_CHANNELS } from '../src/shared/ipc'
import { registerIpc, type IpcDeps, type IpcLike } from '../src/main/ipc/register'

type Listener = (event: { senderFrame?: { url: string } | null }, raw: unknown) => unknown

function setup(overrides: Partial<IpcDeps> = {}) {
  const handlers = new Map<string, Listener>()
  const ipc: IpcLike = {
    handle: (channel, listener) => {
      handlers.set(channel, listener as Listener)
    },
  }
  const deps = {
    ipc,
    isTrustedUrl: (url: string) => url.startsWith('file:///app/'),
    logger: { error: vi.fn() },
    repository: {
      listBuckets: vi.fn().mockResolvedValue([{ kind: 'bucket', name: 'bkt', key: 'bkt' }]),
      list: vi.fn().mockResolvedValue({ entries: [] }),
      listAll: vi.fn().mockResolvedValue({ objects: [], truncated: false }),
      deleteObject: vi.fn().mockResolvedValue(undefined),
      deletePrefix: vi.fn().mockResolvedValue(undefined),
    },
    aliases: { list: vi.fn().mockResolvedValue([]), set: vi.fn().mockResolvedValue([]), remove: vi.fn().mockResolvedValue([]) },
    aws: Object.assign(vi.fn().mockResolvedValue({ stdout: 'default\ndev\n', stderr: '' }), { json: vi.fn() }),
    transfers: { findConflicts: vi.fn(), enqueue: vi.fn().mockResolvedValue(['id']), previewDuplicate: vi.fn(), duplicate: vi.fn() },
    queue: { snapshot: vi.fn().mockReturnValue([]), cancel: vi.fn(), retry: vi.fn(), clearFinished: vi.fn() },
    editor: {
      open: vi.fn().mockResolvedValue('11111111-1111-4111-8111-111111111111'),
      load: vi.fn(),
      save: vi.fn(),
      reload: vi.fn(),
      close: vi.fn(),
    },
    openEditorWindow: vi.fn(),
    ...overrides,
  } as unknown as IpcDeps
  registerIpc(deps)
  const trusted = { senderFrame: { url: 'file:///app/index.html' } }
  const call = (channel: string, raw?: unknown, event: { senderFrame?: { url: string } | null } = trusted) =>
    handlers.get(channel)!(event, raw)
  return { deps, handlers, call }
}

describe('registerIpc', () => {
  test('registers every request/response channel', () => {
    const { handlers } = setup()
    const expected = Object.values(IPC_CHANNELS).filter(
      (channel) => channel !== IPC_CHANNELS.transfersChanged && channel !== IPC_CHANNELS.editorSetDirty,
    )
    expect([...handlers.keys()].sort()).toEqual([...expected].sort())
  })

  test('rejects calls from an untrusted sender frame', async () => {
    const { call, deps } = setup()

    const result = await call(IPC_CHANNELS.s3ListBuckets, { connection: {} }, { senderFrame: { url: 'https://evil.example/' } })

    expect(result).toEqual({ ok: false, error: { kind: 'forbidden', message: 'The request came from an untrusted source.' } })
    expect(deps.repository.listBuckets).not.toHaveBeenCalled()
  })

  test('rejects calls without a sender frame', async () => {
    const { call } = setup()
    expect(await call(IPC_CHANNELS.profilesList, undefined, {})).toMatchObject({ ok: false, error: { kind: 'forbidden' } })
  })

  test('lists buckets through the repository', async () => {
    const { call, deps } = setup()
    const result = await call(IPC_CHANNELS.s3ListBuckets, { connection: { profile: 'dev' } })
    expect(result).toMatchObject({ ok: true })
    expect(deps.repository.listBuckets).toHaveBeenCalledWith({ profile: 'dev' })
  })

  test('lists a whole bucket through the repository', async () => {
    const { call, deps } = setup()
    const result = await call(IPC_CHANNELS.s3ListAll, { connection: { profile: 'dev' }, bucket: 'bkt' })
    expect(result).toMatchObject({ ok: true })
    expect(deps.repository.listAll).toHaveBeenCalledWith({ profile: 'dev' }, 'bkt')
  })

  test('validates payloads before touching the repository', async () => {
    const { call, deps } = setup()
    expect(await call(IPC_CHANNELS.s3List, { connection: {}, bucket: 'x', prefix: '' })).toMatchObject({
      ok: false,
      error: { kind: 'invalid-input' },
    })
    expect(deps.repository.list).not.toHaveBeenCalled()
  })

  test('lists profiles', async () => {
    const { call } = setup()
    expect(await call(IPC_CHANNELS.profilesList)).toEqual({ ok: true, data: ['default', 'dev'] })
  })

  test('deletes files and folders with the matching repository operation', async () => {
    const { call, deps } = setup()

    await call(IPC_CHANNELS.s3Delete, {
      connection: {},
      bucket: 'bkt',
      items: [
        { kind: 'file', key: 'a.txt' },
        { kind: 'folder', key: 'old/' },
      ],
    })

    expect(deps.repository.deleteObject).toHaveBeenCalledWith({}, 'bkt', 'a.txt')
    expect(deps.repository.deletePrefix).toHaveBeenCalledWith({}, 'bkt', 'old/')
  })

  test('opening the editor creates a session and opens a window, closing the session if the window fails', async () => {
    const { call, deps } = setup()
    expect(await call(IPC_CHANNELS.editorOpen, { connection: {}, bucket: 'bkt', key: 'a.txt' })).toEqual({ ok: true, data: null })
    expect(deps.openEditorWindow).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 'a.txt — bkt')

    const failing = setup({
      openEditorWindow: vi.fn(() => {
        throw new Error('window failed')
      }),
    } as Partial<IpcDeps>)
    expect(await failing.call(IPC_CHANNELS.editorOpen, { connection: {}, bucket: 'bkt', key: 'a.txt' })).toMatchObject({ ok: false })
    expect(failing.deps.editor.close).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111')
  })

  test('cancel, retry and clear go to the queue', async () => {
    const { call, deps } = setup()
    const id = '22222222-2222-4222-8222-222222222222'
    await call(IPC_CHANNELS.transfersCancel, { id })
    await call(IPC_CHANNELS.transfersRetry, { id })
    await call(IPC_CHANNELS.transfersClearFinished)
    expect(deps.queue.cancel).toHaveBeenCalledWith(id)
    expect(deps.queue.retry).toHaveBeenCalledWith(id)
    expect(deps.queue.clearFinished).toHaveBeenCalled()
  })

  test('every channel answers a valid request with an ok result', async () => {
    const id = '33333333-3333-4333-8333-333333333333'
    const connection = {}
    const duplicate = { connection, bucket: 'bkt', prefix: 'a/', destinationBucket: 'bkt', destinationParentPrefix: '', newName: 'b' }
    const upload = {
      direction: 'upload',
      connection,
      bucket: 'bkt',
      prefix: '',
      items: [{ kind: 'file', name: 'a', path: '/tmp/a' }],
      conflictPolicy: 'skip',
    }
    const { call, deps } = setup()
    const transfers = deps.transfers as unknown as Record<string, ReturnType<typeof vi.fn>>
    transfers['findConflicts']!.mockResolvedValue([])
    transfers['previewDuplicate']!.mockResolvedValue({})
    transfers['duplicate']!.mockResolvedValue(id)
    const editor = deps.editor as unknown as Record<string, ReturnType<typeof vi.fn>>
    editor['load']!.mockResolvedValue({})
    editor['save']!.mockResolvedValue({ status: 'saved', etag: 'e' })
    editor['reload']!.mockResolvedValue({})

    const requests: [string, unknown][] = [
      [IPC_CHANNELS.profilesSsoLogin, { profile: 'dev' }],
      [IPC_CHANNELS.aliasesList, undefined],
      [IPC_CHANNELS.aliasesSet, { bucket: 'bkt', prefix: 'a/', alias: 'DM' }],
      [IPC_CHANNELS.aliasesRemove, { bucket: 'bkt', prefix: 'a/' }],
      [IPC_CHANNELS.s3List, { connection, bucket: 'bkt', prefix: '' }],
      [IPC_CHANNELS.s3PreviewDuplicate, duplicate],
      [IPC_CHANNELS.s3Duplicate, duplicate],
      [IPC_CHANNELS.localRoots, undefined],
      [IPC_CHANNELS.localList, { path: '/' }],
      [IPC_CHANNELS.localParent, { path: '/tmp/a' }],
      [IPC_CHANNELS.transfersFindConflicts, upload],
      [IPC_CHANNELS.transfersEnqueue, upload],
      [IPC_CHANNELS.transfersList, undefined],
      [IPC_CHANNELS.editorLoad, { sessionId: id }],
      [IPC_CHANNELS.editorReload, { sessionId: id }],
      [IPC_CHANNELS.editorSave, { sessionId: id, content: 'x' }],
    ]
    for (const [channel, payload] of requests) {
      expect(await call(channel, payload), channel).toMatchObject({ ok: true })
    }
  })

  test('alias calls go to the store and invalid payloads are rejected before it', async () => {
    const { call, deps } = setup()

    await call(IPC_CHANNELS.aliasesSet, { bucket: 'bkt', prefix: 'a/', alias: 'DM' })
    await call(IPC_CHANNELS.aliasesRemove, { bucket: 'bkt', prefix: 'a/' })
    expect(await call(IPC_CHANNELS.aliasesSet, { bucket: 'x', prefix: '', alias: 'DM' })).toMatchObject({
      ok: false,
      error: { kind: 'invalid-input' },
    })

    expect(deps.aliases.set).toHaveBeenCalledTimes(1)
    expect(deps.aliases.set).toHaveBeenCalledWith({ bucket: 'bkt', prefix: 'a/', alias: 'DM' })
    expect(deps.aliases.remove).toHaveBeenCalledWith('bkt', 'a/')
  })
})
