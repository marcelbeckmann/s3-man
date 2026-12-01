import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../shared/channels'
import type { S3ManApi } from '../shared/ipc'
import type { TransferJob } from '../shared/types'

const invoke = <T>(channel: string, request?: unknown): Promise<T> => ipcRenderer.invoke(channel, request) as Promise<T>

const api: S3ManApi = {
  aliases: {
    list: () => invoke(IPC_CHANNELS.aliasesList),
    set: (request) => invoke(IPC_CHANNELS.aliasesSet, request),
    remove: (request) => invoke(IPC_CHANNELS.aliasesRemove, request),
  },
  profiles: {
    list: () => invoke(IPC_CHANNELS.profilesList),
    ssoLogin: (request) => invoke(IPC_CHANNELS.profilesSsoLogin, request),
  },
  s3: {
    listBuckets: (request) => invoke(IPC_CHANNELS.s3ListBuckets, request),
    list: (request) => invoke(IPC_CHANNELS.s3List, request),
    listAll: (request) => invoke(IPC_CHANNELS.s3ListAll, request),
    delete: (request) => invoke(IPC_CHANNELS.s3Delete, request),
    previewDuplicate: (request) => invoke(IPC_CHANNELS.s3PreviewDuplicate, request),
    duplicate: (request) => invoke(IPC_CHANNELS.s3Duplicate, request),
  },
  local: {
    roots: () => invoke(IPC_CHANNELS.localRoots),
    list: (request) => invoke(IPC_CHANNELS.localList, request),
    parent: (request) => invoke(IPC_CHANNELS.localParent, request),
  },
  transfers: {
    findConflicts: (request) => invoke(IPC_CHANNELS.transfersFindConflicts, request),
    enqueue: (request) => invoke(IPC_CHANNELS.transfersEnqueue, request),
    list: () => invoke(IPC_CHANNELS.transfersList),
    cancel: (request) => invoke(IPC_CHANNELS.transfersCancel, request),
    retry: (request) => invoke(IPC_CHANNELS.transfersRetry, request),
    clearFinished: () => invoke(IPC_CHANNELS.transfersClearFinished),
    onChange: (listener) => {
      const wrapped = (_event: unknown, jobs: readonly TransferJob[]): void => listener(jobs)
      ipcRenderer.on(IPC_CHANNELS.transfersChanged, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.transfersChanged, wrapped)
      }
    },
  },
  editor: {
    open: (request) => invoke(IPC_CHANNELS.editorOpen, request),
    load: (request) => invoke(IPC_CHANNELS.editorLoad, request),
    save: (request) => invoke(IPC_CHANNELS.editorSave, request),
    reload: (request) => invoke(IPC_CHANNELS.editorReload, request),
    setDirty: (request) => {
      ipcRenderer.send(IPC_CHANNELS.editorSetDirty, request)
    },
  },
}

contextBridge.exposeInMainWorld('s3man', api)
