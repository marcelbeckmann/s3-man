import { describe, expect, test, vi } from 'vitest'
import { createCliS3Repository } from '../src/main/aws/cliS3Repository'
import type { AwsRunner } from '../src/main/aws/awsRunner'

const conn = { profile: 'dev' }

function fakeRunner(jsonResult: unknown = {}): { runner: AwsRunner; run: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> } {
  const run = vi.fn().mockResolvedValue({ stdout: '', stderr: '' })
  const json = vi.fn().mockResolvedValue(jsonResult)
  return { runner: Object.assign(run, { json }) as unknown as AwsRunner, run, json }
}

describe('listBuckets', () => {
  test('maps buckets to entries', async () => {
    const { runner, json } = fakeRunner({ Buckets: [{ Name: 'alpha', CreationDate: '2026-01-01T00:00:00+00:00' }, { Name: 'beta' }] })
    const repo = createCliS3Repository(runner)

    const entries = await repo.listBuckets(conn)

    expect(json).toHaveBeenCalledWith(['s3api', 'list-buckets'], conn)
    expect(entries.map((e) => [e.kind, e.name, e.key])).toEqual([
      ['bucket', 'alpha', 'alpha'],
      ['bucket', 'beta', 'beta'],
    ])
  })

  test('returns empty list when there are no buckets', async () => {
    const repo = createCliS3Repository(fakeRunner({}).runner)
    expect(await repo.listBuckets(conn)).toEqual([])
  })
})

describe('list', () => {
  const page = {
    CommonPrefixes: [{ Prefix: 'logs/2026/' }],
    Contents: [
      { Key: 'logs/', Size: 0, ETag: '"x"' },
      { Key: 'logs/a.txt', Size: 12, LastModified: '2026-02-02T10:00:00+00:00', StorageClass: 'STANDARD', ETag: '"abc"' },
    ],
    NextToken: 'tok2',
  }

  test('lists folders and files, hides the folder placeholder and exposes the next token', async () => {
    const { runner, json } = fakeRunner(page)
    const repo = createCliS3Repository(runner)

    const result = await repo.list(conn, 'bkt', 'logs/')

    expect(json).toHaveBeenCalledWith(
      ['s3api', 'list-objects-v2', '--bucket', 'bkt', '--prefix=logs/', '--delimiter', '/', '--max-items', '500'],
      conn,
    )
    expect(result.entries).toEqual([
      { kind: 'folder', name: '2026', key: 'logs/2026/' },
      {
        kind: 'file',
        name: 'a.txt',
        key: 'logs/a.txt',
        size: 12,
        modified: '2026-02-02T10:00:00+00:00',
        storageClass: 'STANDARD',
        etag: 'abc',
      },
    ])
    expect(result.nextToken).toBe('tok2')
  })

  test('passes the starting token when continuing', async () => {
    const { runner, json } = fakeRunner({})
    await createCliS3Repository(runner).list(conn, 'bkt', '', 'tok2')

    expect(json.mock.calls[0]![0]).toEqual(expect.arrayContaining(['--starting-token=tok2']))
  })

  test('rejects an invalid bucket name before calling the CLI', async () => {
    const { runner, json } = fakeRunner({})
    await expect(createCliS3Repository(runner).list(conn, 'Bad Bucket', '')).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(json).not.toHaveBeenCalled()
  })
})

describe('listAll', () => {
  test('lists the whole bucket without a delimiter, capped at 100000 objects', async () => {
    const { runner, json } = fakeRunner({ Contents: [{ Key: 'a/b.txt', Size: 3, ETag: '"e"' }, { Key: 'a/', Size: 0 }] })

    const result = await createCliS3Repository(runner).listAll(conn, 'bkt')

    expect(json).toHaveBeenCalledWith(['s3api', 'list-objects-v2', '--bucket', 'bkt', '--max-items', '100000'], conn)
    expect(result).toEqual({
      objects: [
        { kind: 'file', name: 'a/b.txt', key: 'a/b.txt', size: 3, etag: 'e' },
        { kind: 'file', name: 'a/', key: 'a/', size: 0 },
      ],
      truncated: false,
    })
  })

  test('reports truncation when the CLI returns a NextToken', async () => {
    const result = await createCliS3Repository(fakeRunner({ Contents: [], NextToken: 't' }).runner).listAll(conn, 'bkt')
    expect(result.truncated).toBe(true)
  })

  test('returns an empty listing for an empty bucket', async () => {
    expect(await createCliS3Repository(fakeRunner({}).runner).listAll(conn, 'bkt')).toEqual({ objects: [], truncated: false })
  })

  test('rejects an invalid bucket name', async () => {
    await expect(createCliS3Repository(fakeRunner({}).runner).listAll(conn, 'Bad_Bucket')).rejects.toMatchObject({ kind: 'invalid-input' })
  })
})

describe('head', () => {
  test('returns object metadata with unquoted etag', async () => {
    const { runner, json } = fakeRunner({
      ETag: '"e1"',
      ContentLength: 5,
      LastModified: 'Mon, 02 Feb 2026 10:00:00 GMT',
      ContentType: 'text/plain',
    })

    const meta = await createCliS3Repository(runner).head(conn, 'bkt', 'a.txt')

    expect(json).toHaveBeenCalledWith(['s3api', 'head-object', '--bucket', 'bkt', '--key=a.txt'], conn)
    expect(meta).toEqual({ etag: 'e1', size: 5, modified: 'Mon, 02 Feb 2026 10:00:00 GMT', contentType: 'text/plain' })
  })
})

describe('transfers of a single file', () => {
  test('download uses s3 cp with the s3 uri and local path as separate args', async () => {
    const { runner, run } = fakeRunner()
    await createCliS3Repository(runner).download(conn, 'bkt', 'dir/a.txt', '/tmp/a.txt')
    expect(run).toHaveBeenCalledWith(['s3', 'cp', 's3://bkt/dir/a.txt', '/tmp/a.txt', '--only-show-errors'], conn)
  })

  test('upload uses s3 cp from local path to the s3 uri', async () => {
    const { runner, run } = fakeRunner()
    await createCliS3Repository(runner).upload(conn, '/tmp/a.txt', 'bkt', 'dir/a.txt')
    expect(run).toHaveBeenCalledWith(['s3', 'cp', '/tmp/a.txt', 's3://bkt/dir/a.txt', '--only-show-errors'], conn)
  })
})

describe('summarizePrefix', () => {
  test('sums object count and bytes across all pages via the CLI Summary', async () => {
    const { runner, json } = fakeRunner([10, 5])

    const summary = await createCliS3Repository(runner).summarizePrefix(conn, 'bkt', 'p/')

    expect(json).toHaveBeenCalledWith(['s3api', 'list-objects-v2', '--bucket', 'bkt', '--prefix=p/', '--query', 'Contents[].Size'], conn)
    expect(summary).toEqual({ objects: 2, bytes: 15 })
  })

  test('returns zeros for an empty prefix', async () => {
    const summary = await createCliS3Repository(fakeRunner({}).runner).summarizePrefix(conn, 'bkt', 'none/')
    expect(summary).toEqual({ objects: 0, bytes: 0 })
  })
})

describe('copyPrefix (folder duplication)', () => {
  test('copies recursively server-side between normalized prefixes', async () => {
    const { runner, run } = fakeRunner()

    await createCliS3Repository(runner).copyPrefix(conn, { bucket: 'bkt', prefix: 'reports' }, { bucket: 'bkt2', prefix: 'reports-copy' })

    expect(run).toHaveBeenCalledWith(
      ['s3', 'cp', 's3://bkt/reports/', 's3://bkt2/reports-copy/', '--recursive', '--only-show-errors'],
      conn,
    )
  })

  test('refuses to copy a prefix into itself or its own child', async () => {
    const { runner, run } = fakeRunner()
    const repo = createCliS3Repository(runner)

    await expect(repo.copyPrefix(conn, { bucket: 'bkt', prefix: 'a/' }, { bucket: 'bkt', prefix: 'a/' })).rejects.toMatchObject({
      kind: 'invalid-input',
    })
    await expect(repo.copyPrefix(conn, { bucket: 'bkt', prefix: 'a/' }, { bucket: 'bkt', prefix: 'a/sub/' })).rejects.toMatchObject({
      kind: 'invalid-input',
    })
    expect(run).not.toHaveBeenCalled()
  })

  test('refuses to copy the bucket root with an empty source prefix into the same bucket', async () => {
    const { runner } = fakeRunner()
    await expect(
      createCliS3Repository(runner).copyPrefix(conn, { bucket: 'bkt', prefix: '' }, { bucket: 'bkt', prefix: 'copy/' }),
    ).rejects.toMatchObject({ kind: 'invalid-input' })
  })
})

describe('prefixHasObjects', () => {
  test('is true when at least one key exists below the prefix', async () => {
    const { runner, json } = fakeRunner({ Contents: [{ Key: 'p/a' }] })
    expect(await createCliS3Repository(runner).prefixHasObjects(conn, 'bkt', 'p')).toBe(true)
    expect(json).toHaveBeenCalledWith(['s3api', 'list-objects-v2', '--bucket', 'bkt', '--prefix=p/', '--max-items', '1'], conn)
  })

  test('is false for an empty result', async () => {
    expect(await createCliS3Repository(fakeRunner({}).runner).prefixHasObjects(conn, 'bkt', 'p/')).toBe(false)
  })
})

describe('delete', () => {
  test('deleteObject uses s3 rm on the exact key', async () => {
    const { runner, run } = fakeRunner()
    await createCliS3Repository(runner).deleteObject(conn, 'bkt', 'a.txt')
    expect(run).toHaveBeenCalledWith(['s3', 'rm', 's3://bkt/a.txt', '--only-show-errors'], conn)
  })

  test('deletePrefix removes recursively and refuses an empty prefix', async () => {
    const { runner, run } = fakeRunner()
    const repo = createCliS3Repository(runner)

    await repo.deletePrefix(conn, 'bkt', 'old')
    expect(run).toHaveBeenCalledWith(['s3', 'rm', 's3://bkt/old/', '--recursive', '--only-show-errors'], conn)

    await expect(repo.deletePrefix(conn, 'bkt', '')).rejects.toMatchObject({ kind: 'invalid-input' })
  })
})

describe('values that start with a dash', () => {
  test('list passes the prefix and token in "=" form so the CLI does not read them as options', async () => {
    const { runner, json } = fakeRunner({})
    await createCliS3Repository(runner).list(conn, 'bkt', '-backup/', '-tok')

    const args = json.mock.calls[0]![0] as string[]
    expect(args).toContain('--prefix=-backup/')
    expect(args).toContain('--starting-token=-tok')
  })

  test('head, summarize and existence checks use the "=" form too', async () => {
    const { runner, json } = fakeRunner({})
    const repo = createCliS3Repository(runner)

    await repo.head(conn, 'bkt', '-x')
    await repo.summarizePrefix(conn, 'bkt', '-p')
    await repo.prefixHasObjects(conn, 'bkt', '-p')

    expect(json.mock.calls[0]![0]).toContain('--key=-x')
    expect(json.mock.calls[1]![0]).toContain('--prefix=-p/')
    expect(json.mock.calls[2]![0]).toContain('--prefix=-p/')
  })

  test('copies sibling prefixes that merely share a name stem', async () => {
    const { runner, run } = fakeRunner()
    await createCliS3Repository(runner).copyPrefix(conn, { bucket: 'bkt', prefix: 'a/' }, { bucket: 'bkt', prefix: 'ab/' })
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('local path validation', () => {
  test.each(['-x', 'relative.txt', 's3://other/key', '', '~/a.txt'])('download and upload reject %j', async (localPath) => {
    const { runner, run } = fakeRunner()
    const repo = createCliS3Repository(runner)

    await expect(repo.download(conn, 'bkt', 'a.txt', localPath)).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(repo.upload(conn, localPath, 'bkt', 'a.txt')).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('prefix validation', () => {
  test('rejects prefixes with control characters or excessive length before calling the CLI', async () => {
    const { runner, json, run } = fakeRunner({})
    const repo = createCliS3Repository(runner)
    const tooLong = 'x'.repeat(1100)

    await expect(repo.list(conn, 'bkt', 'a\u0000b')).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(repo.summarizePrefix(conn, 'bkt', tooLong)).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(repo.prefixHasObjects(conn, 'bkt', 'a\u0001')).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(repo.copyPrefix(conn, { bucket: 'bkt', prefix: 'a\u0000' }, { bucket: 'bkt2', prefix: 'b' })).rejects.toMatchObject({
      kind: 'invalid-input',
    })
    await expect(repo.deletePrefix(conn, 'bkt', tooLong)).rejects.toMatchObject({ kind: 'invalid-input' })
    expect(json).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })
})

describe('folder transfers and cancellation', () => {
  test('uploadFolder copies a local directory recursively under the destination prefix', async () => {
    const { runner, run } = fakeRunner()
    await createCliS3Repository(runner).uploadFolder(conn, '/home/u/docs', 'bkt', 'backup/docs')
    expect(run).toHaveBeenCalledWith(['s3', 'cp', '/home/u/docs', 's3://bkt/backup/docs/', '--recursive', '--only-show-errors'], conn)
  })

  test('downloadFolder copies a prefix recursively into a local directory', async () => {
    const { runner, run } = fakeRunner()
    await createCliS3Repository(runner).downloadFolder(conn, 'bkt', 'backup/docs', '/home/u/docs')
    expect(run).toHaveBeenCalledWith(['s3', 'cp', 's3://bkt/backup/docs/', '/home/u/docs', '--recursive', '--only-show-errors'], conn)
  })

  test('folder transfers validate local paths and prefixes', async () => {
    const { runner, run } = fakeRunner()
    const repo = createCliS3Repository(runner)
    await expect(repo.uploadFolder(conn, '-x', 'bkt', 'a/')).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(repo.downloadFolder(conn, 'bkt', 'a\u0000', '/tmp/x')).rejects.toMatchObject({ kind: 'invalid-input' })
    await expect(repo.downloadFolder(conn, 'bkt', '', '/tmp/x')).resolves.toBeUndefined()
    expect(run).toHaveBeenCalledTimes(1)
  })

  test('transfer operations forward the abort signal to the runner', async () => {
    const { runner, run } = fakeRunner()
    const { signal } = new AbortController()
    const repo = createCliS3Repository(runner)

    await repo.download(conn, 'bkt', 'a.txt', '/tmp/a.txt', signal)
    await repo.upload(conn, '/tmp/a.txt', 'bkt', 'a.txt', signal)
    await repo.copyPrefix(conn, { bucket: 'bkt', prefix: 'a/' }, { bucket: 'bkt', prefix: 'b/' }, signal)

    for (const call of run.mock.calls) expect(call[2]).toEqual({ signal })
  })
})

describe('object headers preserved across edits', () => {
  test('head returns optional headers and user metadata when present', async () => {
    const { runner } = fakeRunner({
      ETag: '"e"',
      ContentLength: 3,
      LastModified: 'x',
      ContentType: 'application/json',
      CacheControl: 'max-age=60',
      ContentDisposition: 'inline',
      ContentEncoding: 'gzip',
      ContentLanguage: 'de',
      Metadata: { owner: 'team-a' },
      StorageClass: 'STANDARD_IA',
    })

    const meta = await createCliS3Repository(runner).head(conn, 'bkt', 'a.json')

    expect(meta).toMatchObject({
      contentType: 'application/json',
      cacheControl: 'max-age=60',
      contentDisposition: 'inline',
      contentEncoding: 'gzip',
      contentLanguage: 'de',
      metadata: { owner: 'team-a' },
      storageClass: 'STANDARD_IA',
    })
  })

  test('upload passes the headers back so a save does not reset them', async () => {
    const { runner, run } = fakeRunner()

    await createCliS3Repository(runner).upload(conn, '/tmp/a.json', 'bkt', 'a.json', undefined, {
      contentType: 'application/json',
      cacheControl: 'max-age=60',
      contentDisposition: 'inline',
      contentEncoding: 'gzip',
      contentLanguage: 'de',
      metadata: { owner: 'team-a' },
      storageClass: 'STANDARD_IA',
    })

    expect(run).toHaveBeenCalledWith(
      [
        's3',
        'cp',
        '/tmp/a.json',
        's3://bkt/a.json',
        '--only-show-errors',
        '--content-type=application/json',
        '--cache-control=max-age=60',
        '--content-disposition=inline',
        '--content-encoding=gzip',
        '--content-language=de',
        '--storage-class=STANDARD_IA',
        '--metadata={"owner":"team-a"}',
      ],
      conn,
    )
  })

  test('upload omits flags for absent headers and the default storage class', async () => {
    const { runner, run } = fakeRunner()
    await createCliS3Repository(runner).upload(conn, '/tmp/a.txt', 'bkt', 'a.txt', undefined, { storageClass: 'STANDARD', metadata: {} })
    expect(run).toHaveBeenCalledWith(['s3', 'cp', '/tmp/a.txt', 's3://bkt/a.txt', '--only-show-errors'], conn)
  })
})
