import { BrowserWindow, dialog, ipcMain, session, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import appIcon from '../../resources/icon.png?asset'
import { IPC_CHANNELS } from '../shared/channels'
import { isTrustedRendererUrl } from './trust'

/** Window and taskbar icon on Windows and Linux; macOS takes the icon from the app bundle. */
export const APP_ICON = appIcon

const MAIN_WINDOW_SIZE = { width: 1360, height: 840 } as const
const EDITOR_WINDOW_SIZE = { width: 1040, height: 720 } as const

const devServerUrl = (): string | undefined => process.env['ELECTRON_RENDERER_URL']
const rendererDirectory = (): string => join(__dirname, '../renderer')

export function isTrustedUrl(url: string): boolean {
  return isTrustedRendererUrl(url, { devServerUrl: devServerUrl(), rendererFileUrl: pathToFileURL(rendererDirectory()).href })
}

function loadRenderer(window: BrowserWindow, query: Record<string, string>): Promise<void> {
  const dev = devServerUrl()
  if (dev) return window.loadURL(`${dev}?${new URLSearchParams(query).toString()}`)
  return window.loadFile(join(rendererDirectory(), 'index.html'), { query })
}

function secureWindow(options: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const window = new BrowserWindow({
    ...options,
    ...(process.platform === 'darwin' ? {} : { icon: APP_ICON }),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })
  window.once('ready-to-show', () => window.show())
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault()
  })
  return window
}

/** No web permission (camera, notifications, ...) is ever needed by this app. */
export function lockDownPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
}

export function createMainWindow(): BrowserWindow {
  const window = secureWindow({ ...MAIN_WINDOW_SIZE, minWidth: 900, minHeight: 560, title: 'S3 Man' })
  void loadRenderer(window, { view: 'main' })
  return window
}

export interface EditorWindowController {
  open(sessionId: string, title: string): void
  broadcastTransfers(jobs: unknown): void
}

export function createEditorWindows(onClosed: (sessionId: string) => void): EditorWindowController {
  const windows = new Map<string, BrowserWindow>()
  const dirty = new Set<string>()

  ipcMain.on(IPC_CHANNELS.editorSetDirty, (event, request: unknown) => {
    const { sessionId, dirty: isDirty } = (request ?? {}) as { sessionId?: unknown; dirty?: unknown }
    if (typeof sessionId !== 'string' || typeof isDirty !== 'boolean') return
    const owner = windows.get(sessionId)
    if (!owner || owner.webContents !== event.sender) return
    if (isDirty) dirty.add(sessionId)
    else dirty.delete(sessionId)
  })

  const open = (sessionId: string, title: string): void => {
    const window = secureWindow({ ...EDITOR_WINDOW_SIZE, minWidth: 560, minHeight: 360, title })
    windows.set(sessionId, window)
    window.on('close', (event) => {
      if (!dirty.has(sessionId)) return
      const choice = dialog.showMessageBoxSync(window, {
        type: 'warning',
        buttons: ['Discard changes', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: 'You have unsaved changes.',
        detail: 'Closing this window discards them.',
      })
      if (choice === 1) event.preventDefault()
    })
    window.on('closed', () => {
      windows.delete(sessionId)
      dirty.delete(sessionId)
      onClosed(sessionId)
    })
    void loadRenderer(window, { view: 'editor', session: sessionId })
  }

  const broadcastTransfers = (jobs: unknown): void => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC_CHANNELS.transfersChanged, jobs)
  }

  return { open, broadcastTransfers }
}
