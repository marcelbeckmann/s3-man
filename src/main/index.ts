import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import log from 'electron-log/main'
import { rmSync } from 'node:fs'
import { access, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createAliasStore } from './aliases/aliasStore'
import { createAwsRunner } from './aws/awsRunner'
import { createCliS3Repository } from './aws/cliS3Repository'
import { fileIsExecutable, locateAwsBinary } from './aws/locate'
import { createEditorSessions } from './editor/editorSessions'
import { registerIpc } from './ipc/register'
import { ensureDirectory } from './local/fs'
import { createTransferQueue, type TransferQueue } from './transfers/queue'
import { createTransferService } from './transfers/transferService'
import { APP_ICON, createEditorWindows, createMainWindow, isTrustedUrl, lockDownPermissions } from './windows'

log.initialize()
const logger = { error: (message: string, details?: unknown): void => log.error(message, details) }

const EDIT_TEMP_DIRECTORY = 'edit-temp'
const ALIAS_FILE = 'aliases.json'
const PRIVATE_DIRECTORY_MODE = 0o700
const KEEP_RUNNING = 1

function confirmQuitWithTransfers(running: number): boolean {
  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    buttons: ['Quit and cancel transfers', 'Keep running'],
    defaultId: KEEP_RUNNING,
    cancelId: KEEP_RUNNING,
    message: `${running} transfer${running === 1 ? ' is' : 's are'} still running.`,
    detail: 'Quitting now stops them; partially transferred files may be left behind.',
  })
  return choice !== KEEP_RUNNING
}

/** Asks before quitting with active transfers; once the windows are gone it stops them and removes temp files. */
function handleQuit(queue: TransferQueue, tempRoot: string): void {
  app.on('before-quit', (event) => {
    const running = queue.activeCount()
    if (running === 0 || confirmQuitWithTransfers(running)) return
    event.preventDefault()
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })

  // Synchronous on purpose: deferring the quit from inside will-quit is not reliable across platforms.
  app.on('will-quit', () => {
    queue.cancelAll()
    rmSync(tempRoot, { recursive: true, force: true })
  })
}

async function bootstrap(): Promise<void> {
  // Private (0700) directory in the app's own data folder, cleared of leftovers from a crashed run.
  const tempRoot = join(app.getPath('userData'), EDIT_TEMP_DIRECTORY)
  await rm(tempRoot, { recursive: true, force: true })
  await mkdir(tempRoot, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })

  // The override exists for end-to-end tests only; a packaged app always uses the installed CLI.
  const override = app.isPackaged ? undefined : process.env['S3MAN_AWS_BIN']
  const awsBinary = override ?? (await locateAwsBinary({ platform: process.platform, env: process.env, exists: fileIsExecutable }))
  const aws = createAwsRunner({ bin: awsBinary })
  const repository = createCliS3Repository(aws)

  const editorWindows = createEditorWindows((sessionId) => {
    void editor.close(sessionId)
  })
  const queue = createTransferQueue({ onChange: (jobs) => editorWindows.broadcastTransfers(jobs) })
  const transfers = createTransferService({
    repository,
    queue,
    localExists: (path) =>
      access(path).then(
        () => true,
        () => false,
      ),
    ensureDirectory,
  })
  const editor = createEditorSessions({ repository, tempRoot })
  const aliases = createAliasStore({ filePath: join(app.getPath('userData'), ALIAS_FILE), logger })

  registerIpc({
    ipc: ipcMain,
    isTrustedUrl,
    logger,
    repository,
    aws,
    aliases,
    transfers,
    queue,
    editor,
    openEditorWindow: (sessionId, title) => editorWindows.open(sessionId, title),
  })

  handleQuit(queue, tempRoot)
  // A packaged macOS app gets its Dock icon from the bundle; during development it has to be set explicitly.
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(APP_ICON)
  lockDownPermissions()
  createMainWindow()
}

// A second instance would clear the first one's editor temp files, so only one instance may run.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows()
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      log.error('Failed to start', error)
      app.exit(1)
    })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
