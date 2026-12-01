import { readdir, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AwsError } from '../src/main/aws/awsRunner'
import type { S3Repository } from '../src/main/aws/s3Repository'
import { createEditorSessions } from '../src/main/editor/editorSessions'

const connection = { profile: 'dev' }
let tempRoot: string

interface RemoteObject {
  body: Buffer
  etag: string
  contentType?: string
  cacheControl?: string
}

function fakeRepo(remote: Map<string, RemoteObject>) {
  let counter = 0
  return {
    head: vi.fn(async (_c, bucket: string, key: string) => {
      const object = remote.get(`${bucket}/${key}`)
      if (!object) throw new AwsError('not-found', 'nf')
      return {
        etag: object.etag,
        size: object.body.length,
        modified: '',
        contentType: object.contentType ?? '',
        ...(object.cacheControl ? { cacheControl: object.cacheControl } : {}),
      }
    }),
    download: vi.fn(async (_c, bucket: string, key: string, localPath: string) => {
      await writeFile(localPath, remote.get(`${bucket}/${key}`)!.body)
    }),
    upload: vi.fn(
      async (_c, localPath: string, bucket: string, key: string, _signal, headers?: { contentType?: string; cacheControl?: string }) => {
        counter += 1
        remote.set(`${bucket}/${key}`, { body: await readFile(localPath), etag: `etag-${counter}`, ...headers })
      },
    ),
  } as unknown as S3Repository & { head: ReturnType<typeof vi.fn>; download: ReturnType<typeof vi.fn>; upload: ReturnType<typeof vi.fn> }
}

const setup = (body: string | Buffer = 'hello', maxBytes = 1024) => {
  const remote = new Map<string, RemoteObject>([['bkt/dir/notes.txt', { body: Buffer.from(body), etag: 'etag-0' }]])
  const repository = fakeRepo(remote)
  const sessions = createEditorSessions({ repository, tempRoot, maxBytes })
  return { remote, repository, sessions }
}

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 's3man-edit-'))
})
afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true })
})

describe('open and load', () => {
  test('downloads the object into a private temp directory and exposes its content and etag', async () => {
    const { sessions } = setup('héllo wörld')

    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')
    const document = await sessions.load(sessionId)

    expect(document).toEqual({ bucket: 'bkt', key: 'dir/notes.txt', content: 'héllo wörld', etag: 'etag-0' })
    expect(await readdir(tempRoot)).toHaveLength(1)
  })

  test('refuses files above the size cap without downloading them', async () => {
    const { sessions, repository } = setup('x'.repeat(2000), 1024)

    await expect(sessions.open(connection, 'bkt', 'dir/notes.txt')).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(repository.download).not.toHaveBeenCalled()
  })

  test('refuses binary content and cleans up the temp directory', async () => {
    const { sessions } = setup(Buffer.from([0x50, 0x4b, 0x00, 0x03, 0x04]))

    await expect(sessions.open(connection, 'bkt', 'dir/notes.txt')).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(await readdir(tempRoot)).toEqual([])
  })

  test('refuses content that is not valid UTF-8', async () => {
    const { sessions } = setup(Buffer.from([0xff, 0xfe, 0xfa, 0x41]))

    await expect(sessions.open(connection, 'bkt', 'dir/notes.txt')).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(await readdir(tempRoot)).toEqual([])
  })

  test('cleans up when the download fails', async () => {
    const { sessions, repository } = setup()
    repository.download.mockRejectedValueOnce(new AwsError('access-denied', 'denied'))

    await expect(sessions.open(connection, 'bkt', 'dir/notes.txt')).rejects.toMatchObject({ kind: 'access-denied' })
    expect(await readdir(tempRoot)).toEqual([])
  })

  test('uses a safe local file name even for hostile keys', async () => {
    const remote = new Map([['bkt/../../evil.txt', { body: Buffer.from('x'), etag: 'e' }]])
    const sessions = createEditorSessions({ repository: fakeRepo(remote), tempRoot, maxBytes: 1024 })

    await sessions.open(connection, 'bkt', '../../evil.txt')

    const [dir] = await readdir(tempRoot)
    expect(await readdir(join(tempRoot, dir!))).toHaveLength(1)
  })

  test('load rejects unknown sessions', async () => {
    const { sessions } = setup()
    await expect(sessions.load('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ kind: 'not-found' })
  })
})

describe('save', () => {
  test('uploads the edited content and returns the new etag', async () => {
    const { sessions, remote } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')

    const result = await sessions.save(sessionId, 'changed', false)

    expect(result).toEqual({ status: 'saved', etag: 'etag-1' })
    expect(remote.get('bkt/dir/notes.txt')!.body.toString()).toBe('changed')
  })

  test('reports a conflict instead of overwriting when the remote object changed', async () => {
    const { sessions, remote } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')
    remote.set('bkt/dir/notes.txt', { body: Buffer.from('someone else'), etag: 'etag-other' })

    const result = await sessions.save(sessionId, 'mine', false)

    expect(result).toEqual({ status: 'conflict', remoteEtag: 'etag-other' })
    expect(remote.get('bkt/dir/notes.txt')!.body.toString()).toBe('someone else')
  })

  test('force overwrites despite a conflict and later saves use the new etag', async () => {
    const { sessions, remote } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')
    remote.set('bkt/dir/notes.txt', { body: Buffer.from('someone else'), etag: 'etag-other' })

    expect(await sessions.save(sessionId, 'mine', true)).toMatchObject({ status: 'saved' })
    expect(await sessions.save(sessionId, 'mine again', false)).toMatchObject({ status: 'saved' })
  })

  test('reports a conflict when the object was deleted remotely', async () => {
    const { sessions, remote } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')
    remote.delete('bkt/dir/notes.txt')

    expect(await sessions.save(sessionId, 'mine', false)).toMatchObject({ status: 'conflict' })
  })
})

describe('reload', () => {
  test('fetches the current remote content and etag, replacing the local copy', async () => {
    const { sessions, remote } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')
    remote.set('bkt/dir/notes.txt', { body: Buffer.from('new remote text'), etag: 'etag-remote' })

    const document = await sessions.reload(sessionId)

    expect(document).toEqual({ bucket: 'bkt', key: 'dir/notes.txt', content: 'new remote text', etag: 'etag-remote' })
    expect(await sessions.save(sessionId, 'after reload', false)).toMatchObject({ status: 'saved' })
  })

  test('applies the same size and text checks as open', async () => {
    const { sessions, remote } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')
    remote.set('bkt/dir/notes.txt', { body: Buffer.from([0x00, 0x01]), etag: 'etag-bin' })

    await expect(sessions.reload(sessionId)).rejects.toMatchObject({ kind: 'invalid-input' })
  })

  test('rejects unknown sessions', async () => {
    const { sessions } = setup()
    await expect(sessions.reload('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ kind: 'not-found' })
  })
})

describe('close', () => {
  test('removes the temp directory and forgets the session', async () => {
    const { sessions } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')

    await sessions.close(sessionId)

    expect(await readdir(tempRoot)).toEqual([])
    await expect(sessions.load(sessionId)).rejects.toMatchObject({ kind: 'not-found' })
  })

  test('closeAll removes every temp directory', async () => {
    const { sessions } = setup()
    await sessions.open(connection, 'bkt', 'dir/notes.txt')
    await sessions.open(connection, 'bkt', 'dir/notes.txt')

    await sessions.closeAll()

    expect(await readdir(tempRoot)).toEqual([])
  })
})

describe('fidelity and races', () => {
  test('keeps a UTF-8 byte order mark so saving does not silently remove it', async () => {
    const { sessions, remote } = setup(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('bom text')]))
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')

    const { content } = await sessions.load(sessionId)
    await sessions.save(sessionId, content, false)

    expect(content.charCodeAt(0)).toBe(0xfeff)
    expect([...remote.get('bkt/dir/notes.txt')!.body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  })

  test('passes the original content headers back on save', async () => {
    const { sessions, remote, repository } = setup()
    remote.set('bkt/dir/notes.txt', { body: Buffer.from('x'), etag: 'etag-0', contentType: 'application/json', cacheControl: 'max-age=60' })
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')

    await sessions.save(sessionId, 'y', false)

    expect(repository.upload).toHaveBeenCalledWith(
      connection,
      expect.any(String),
      'bkt',
      'dir/notes.txt',
      undefined,
      expect.objectContaining({ contentType: 'application/json', cacheControl: 'max-age=60' }),
    )
  })

  test('closing during a save does not resurrect the session or leave a temp directory behind', async () => {
    const { sessions, repository } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')
    let release!: () => void
    repository.upload.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )

    const saving = sessions.save(sessionId, 'x', false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    await sessions.close(sessionId)
    release()
    await saving.catch(() => undefined)

    await expect(sessions.load(sessionId)).rejects.toMatchObject({ kind: 'not-found' })
    expect(await readdir(tempRoot)).toEqual([])
  })

  test('serializes concurrent saves so etags never go backwards', async () => {
    const { sessions, remote } = setup()
    const sessionId = await sessions.open(connection, 'bkt', 'dir/notes.txt')

    const results = await Promise.all([sessions.save(sessionId, 'one', false), sessions.save(sessionId, 'two', false)])

    expect(results.map((r) => r.status)).toEqual(['saved', 'saved'])
    expect(remote.get('bkt/dir/notes.txt')!.body.toString()).toBe('two')
  })
})
