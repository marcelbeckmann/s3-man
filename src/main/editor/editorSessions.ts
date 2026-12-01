import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AwsConnection } from '../../shared/types'
import type { EditorDocument, SaveResult } from '../../shared/ipc'
import { AwsError } from '../aws/awsRunner'
import type { ObjectHeaders, ObjectMeta, S3Repository } from '../aws/s3Repository'

export const DEFAULT_MAX_EDIT_BYTES = 5 * 1024 * 1024
const BINARY_SNIFF_BYTES = 8000
const UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g

export interface EditorSessionsOptions {
  readonly repository: S3Repository
  readonly tempRoot: string
  readonly maxBytes?: number
}

export interface EditorSessions {
  open(connection: AwsConnection, bucket: string, key: string): Promise<string>
  load(sessionId: string): Promise<EditorDocument>
  save(sessionId: string, content: string, force: boolean): Promise<SaveResult>
  reload(sessionId: string): Promise<EditorDocument>
  close(sessionId: string): Promise<void>
  closeAll(): Promise<void>
}

interface Session {
  readonly connection: AwsConnection
  readonly bucket: string
  readonly key: string
  readonly directory: string
  readonly filePath: string
  readonly etag: string
  readonly headers: ObjectHeaders
}

function invalid(reason: string): AwsError {
  return new AwsError('invalid-input', reason)
}

function safeFileName(key: string): string {
  const cleaned = key.slice(key.lastIndexOf('/') + 1).replace(UNSAFE_FILENAME_CHARS, '_')
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'file' : cleaned
}

function decodeText(bytes: Uint8Array): string {
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) throw invalid('This looks like a binary file and cannot be edited as text.')
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw invalid('This file is not valid UTF-8 text and cannot be edited.')
  }
}

export function createEditorSessions(options: EditorSessionsOptions): EditorSessions {
  const { repository, tempRoot } = options
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_EDIT_BYTES
  const sessions = new Map<string, Session>()
  const queues = new Map<string, Promise<unknown>>()

  /** Save and reload of one session never overlap, so etags and the local file cannot go out of sync. */
  const serialized = <T>(sessionId: string, task: () => Promise<T>): Promise<T> => {
    const result = (queues.get(sessionId) ?? Promise.resolve()).then(task, task)
    queues.set(
      sessionId,
      result.catch(() => undefined),
    )
    return result
  }

  const requireSession = (sessionId: string): Session => {
    const session = sessions.get(sessionId)
    if (!session) throw new AwsError('not-found', 'The editor session no longer exists.')
    return session
  }

  const headersOf = (meta: ObjectMeta): ObjectHeaders => ({
    contentType: meta.contentType,
    ...(meta.cacheControl ? { cacheControl: meta.cacheControl } : {}),
    ...(meta.contentDisposition ? { contentDisposition: meta.contentDisposition } : {}),
    ...(meta.contentEncoding ? { contentEncoding: meta.contentEncoding } : {}),
    ...(meta.contentLanguage ? { contentLanguage: meta.contentLanguage } : {}),
    ...(meta.metadata ? { metadata: meta.metadata } : {}),
    ...(meta.storageClass ? { storageClass: meta.storageClass } : {}),
  })

  const headWithinLimit = async (connection: AwsConnection, bucket: string, key: string): Promise<ObjectMeta> => {
    const meta = await repository.head(connection, bucket, key)
    if (meta.size > maxBytes) {
      throw invalid(`The file is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB editing limit.`)
    }
    return meta
  }

  const open = async (connection: AwsConnection, bucket: string, key: string): Promise<string> => {
    const meta = await headWithinLimit(connection, bucket, key)
    const directory = await mkdtemp(join(tempRoot, 'edit-'))
    try {
      const filePath = join(directory, safeFileName(key))
      await repository.download(connection, bucket, key, filePath)
      decodeText(await readFile(filePath))
      const sessionId = randomUUID()
      sessions.set(sessionId, { connection, bucket, key, directory, filePath, etag: meta.etag, headers: headersOf(meta) })
      return sessionId
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }

  const load = async (sessionId: string): Promise<EditorDocument> => {
    const session = requireSession(sessionId)
    const content = decodeText(await readFile(session.filePath))
    return { bucket: session.bucket, key: session.key, content, etag: session.etag }
  }

  const remoteEtag = async (session: Session): Promise<string | undefined> => {
    try {
      return (await repository.head(session.connection, session.bucket, session.key)).etag
    } catch (error) {
      if ((error as { kind?: unknown } | null)?.kind === 'not-found') return undefined
      throw error
    }
  }

  const saveNow = async (sessionId: string, content: string, force: boolean): Promise<SaveResult> => {
    const session = requireSession(sessionId)
    if (!force) {
      const current = await remoteEtag(session)
      if (current !== session.etag) return { status: 'conflict', remoteEtag: current ?? '' }
    }
    await writeFile(session.filePath, content, 'utf8')
    await repository.upload(session.connection, session.filePath, session.bucket, session.key, undefined, session.headers)
    const meta = await repository.head(session.connection, session.bucket, session.key)
    // The window may have been closed while uploading; never resurrect a closed session.
    if (sessions.has(sessionId)) sessions.set(sessionId, { ...session, etag: meta.etag, headers: headersOf(meta) })
    return { status: 'saved', etag: meta.etag }
  }

  const save = (sessionId: string, content: string, force: boolean): Promise<SaveResult> =>
    serialized(sessionId, () => saveNow(sessionId, content, force))

  const reloadNow = async (sessionId: string): Promise<EditorDocument> => {
    const session = requireSession(sessionId)
    const meta = await headWithinLimit(session.connection, session.bucket, session.key)
    const incoming = `${session.filePath}.incoming`
    try {
      await repository.download(session.connection, session.bucket, session.key, incoming)
      const content = decodeText(await readFile(incoming))
      await writeFile(session.filePath, content, 'utf8')
      if (sessions.has(sessionId)) sessions.set(sessionId, { ...session, etag: meta.etag, headers: headersOf(meta) })
      return { bucket: session.bucket, key: session.key, content, etag: meta.etag }
    } finally {
      await rm(incoming, { force: true })
    }
  }

  const reload = (sessionId: string): Promise<EditorDocument> => serialized(sessionId, () => reloadNow(sessionId))

  const close = async (sessionId: string): Promise<void> => {
    const session = sessions.get(sessionId)
    if (!session) return
    sessions.delete(sessionId)
    queues.delete(sessionId)
    await rm(session.directory, { recursive: true, force: true })
  }

  const closeAll = async (): Promise<void> => {
    await Promise.all([...sessions.keys()].map(close))
  }

  return { open, load, save, reload, close, closeAll }
}
