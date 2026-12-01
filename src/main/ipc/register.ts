import { z } from 'zod'
import {
  IPC_CHANNELS,
  aliasRemoveSchema,
  aliasSetSchema,
  deleteS3Schema,
  duplicateRequestSchema,
  editorSessionSchema,
  jobIdSchema,
  listBucketsSchema,
  listAllS3Schema,
  listS3Schema,
  localPathRequestSchema,
  openEditorSchema,
  profileSchema,
  saveEditorSchema,
  transferRequestSchema,
  type IpcResult,
} from '../../shared/ipc'
import type { AliasStore } from '../aliases/aliasStore'
import type { AwsRunner } from '../aws/awsRunner'
import { listProfiles, ssoLogin } from '../aws/profiles'
import type { S3Repository } from '../aws/s3Repository'
import type { EditorSessions } from '../editor/editorSessions'
import { getRoots, listDirectory, parentOf } from '../local/fs'
import type { TransferQueue } from '../transfers/queue'
import type { TransferService } from '../transfers/transferService'
import { createHandler, type ErrorLogger } from './handler'

export interface SenderEvent {
  readonly senderFrame?: { readonly url: string } | null
}

export interface IpcLike {
  handle(channel: string, listener: (event: SenderEvent, raw: unknown) => unknown): void
}

export interface IpcDeps {
  readonly ipc: IpcLike
  readonly isTrustedUrl: (url: string) => boolean
  readonly logger: ErrorLogger
  readonly repository: Pick<S3Repository, 'listBuckets' | 'list' | 'listAll' | 'deleteObject' | 'deletePrefix'>
  readonly aws: AwsRunner
  readonly aliases: AliasStore
  readonly transfers: TransferService
  readonly queue: Pick<TransferQueue, 'snapshot' | 'cancel' | 'retry' | 'clearFinished'>
  readonly editor: Pick<EditorSessions, 'open' | 'load' | 'save' | 'reload' | 'close'>
  readonly openEditorWindow: (sessionId: string, title: string) => void
}

const noInput = z.unknown()
const FORBIDDEN: IpcResult<never> = { ok: false, error: { kind: 'forbidden', message: 'The request came from an untrusted source.' } }

export function registerIpc(deps: IpcDeps): void {
  const { ipc, isTrustedUrl, logger, repository, aws, aliases, transfers, queue, editor } = deps

  const on = <S extends z.ZodTypeAny, T>(channel: string, schema: S, handler: (input: z.output<S>) => Promise<T>): void => {
    const run = createHandler(schema, handler, logger)
    ipc.handle(channel, async (event, raw) => {
      const url = event.senderFrame?.url
      if (!url || !isTrustedUrl(url)) return FORBIDDEN
      return run(raw)
    })
  }

  on(IPC_CHANNELS.aliasesList, noInput, () => aliases.list())
  on(IPC_CHANNELS.aliasesSet, aliasSetSchema, (record) => aliases.set(record))
  on(IPC_CHANNELS.aliasesRemove, aliasRemoveSchema, ({ bucket, prefix }) => aliases.remove(bucket, prefix))

  on(IPC_CHANNELS.profilesList, noInput, () => listProfiles(aws))
  on(IPC_CHANNELS.profilesSsoLogin, profileSchema, async ({ profile }) => {
    await ssoLogin(aws, profile)
    return null
  })

  on(IPC_CHANNELS.s3ListBuckets, listBucketsSchema, ({ connection }) => repository.listBuckets(connection))
  on(IPC_CHANNELS.s3List, listS3Schema, ({ connection, bucket, prefix, token }) => repository.list(connection, bucket, prefix, token))
  on(IPC_CHANNELS.s3ListAll, listAllS3Schema, ({ connection, bucket }) => repository.listAll(connection, bucket))
  on(IPC_CHANNELS.s3Delete, deleteS3Schema, async ({ connection, bucket, items }) => {
    for (const item of items) {
      if (item.kind === 'folder') await repository.deletePrefix(connection, bucket, item.key)
      else await repository.deleteObject(connection, bucket, item.key)
    }
    return null
  })
  on(IPC_CHANNELS.s3PreviewDuplicate, duplicateRequestSchema, (request) => transfers.previewDuplicate(request))
  on(IPC_CHANNELS.s3Duplicate, duplicateRequestSchema, (request) => transfers.duplicate(request))

  on(IPC_CHANNELS.localRoots, noInput, () => getRoots())
  on(IPC_CHANNELS.localList, localPathRequestSchema, ({ path }) => listDirectory(path))
  on(IPC_CHANNELS.localParent, localPathRequestSchema, async ({ path }) => parentOf(path))

  on(IPC_CHANNELS.transfersFindConflicts, transferRequestSchema, (request) => transfers.findConflicts(request))
  on(IPC_CHANNELS.transfersEnqueue, transferRequestSchema, (request) => transfers.enqueue(request))
  on(IPC_CHANNELS.transfersList, noInput, async () => queue.snapshot())
  on(IPC_CHANNELS.transfersCancel, jobIdSchema, async ({ id }) => {
    queue.cancel(id)
    return null
  })
  on(IPC_CHANNELS.transfersRetry, jobIdSchema, async ({ id }) => {
    queue.retry(id)
    return null
  })
  on(IPC_CHANNELS.transfersClearFinished, noInput, async () => {
    queue.clearFinished()
    return null
  })

  on(IPC_CHANNELS.editorOpen, openEditorSchema, async ({ connection, bucket, key }) => {
    const sessionId = await editor.open(connection, bucket, key)
    try {
      deps.openEditorWindow(sessionId, `${key.slice(key.lastIndexOf('/') + 1)} — ${bucket}`)
    } catch (error) {
      await editor.close(sessionId)
      throw error
    }
    return null
  })
  on(IPC_CHANNELS.editorLoad, editorSessionSchema, ({ sessionId }) => editor.load(sessionId))
  on(IPC_CHANNELS.editorReload, editorSessionSchema, ({ sessionId }) => editor.reload(sessionId))
  on(IPC_CHANNELS.editorSave, saveEditorSchema, ({ sessionId, content, force }) => editor.save(sessionId, content, force))
}
