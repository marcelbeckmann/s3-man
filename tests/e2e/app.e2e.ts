import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

interface FakeState {
  counter: number
  log: string[]
  objects: Record<string, { body: string; etag: string }>
}

const project = resolve(import.meta.dirname, '../..')
let app: ElectronApplication
let page: Page
let workDir: string
let statePath: string

/** Every listing call the fake CLI served so far. */
const readListings = async (): Promise<string[]> => {
  try {
    return (await readFile(`${statePath}.listings`, 'utf8')).split('\n').filter(Boolean)
  } catch {
    return []
  }
}

const readState = async (): Promise<FakeState> => JSON.parse(await readFile(statePath, 'utf8')) as FakeState

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 's3man-e2e-'))
  statePath = join(workDir, 'state.json')
  const initial: FakeState = {
    counter: 0,
    log: [],
    objects: {
      'alpha-bucket/reports/2026/a.txt': { body: 'alpha', etag: '"e1"' },
      'alpha-bucket/reports/2026/sub/b.json': { body: '{"b":1}', etag: '"e2"' },
      'alpha-bucket/notes/hello.py': { body: 'print("hi")\n', etag: '"e3"' },
    },
  }
  await writeFile(statePath, JSON.stringify(initial))
  app = await electron.launch({
    args: [project, `--user-data-dir=${join(workDir, 'profile')}`],
    env: { ...process.env, S3MAN_AWS_BIN: join(project, 'tests/e2e/fake-aws.mjs'), S3MAN_FAKE_STATE: statePath },
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
})

afterAll(async () => {
  await app?.close()
  await rm(workDir, { recursive: true, force: true })
})

const s3Row = (name: string) =>
  page.locator('section[aria-label="S3"] tbody tr').filter({ has: page.locator('.entry-name', { hasText: new RegExp(`^${name}$`) }) })

describe('s3-man', () => {
  test('shows the S3 and local panes side by side and lists buckets', async () => {
    await page.getByRole('region', { name: 'S3' }).waitFor()
    await page.getByRole('region', { name: 'Local files' }).waitFor()
    await s3Row('alpha-bucket').waitFor()
    const profiles = await page.getByLabel('Profile').locator('option').allTextContents()
    expect(profiles).toEqual(['(default)', 'default', 'dev'])
  })

  test('navigates into a bucket and folders', async () => {
    await s3Row('alpha-bucket').dblclick()
    await s3Row('reports').waitFor()
    await s3Row('reports').dblclick()
    await s3Row('2026').waitFor()
  })

  test('serves folders from the bucket index and expands them as a tree without calling S3 again', async () => {
    await page.locator('section[aria-label="S3"][data-index-status="ready"]').waitFor()
    const calls = async (needle: string): Promise<number> => (await readListings()).filter((line) => line.includes(needle)).length
    const perFolder = await calls('--delimiter')
    expect(await calls('list-objects-v2 --bucket alpha-bucket --max-items 100000')).toBe(1)

    // Expand 2026 and then sub in place; children appear below their parent.
    await s3Row('2026').getByRole('button', { name: 'Expand folder' }).click()
    await s3Row('a.txt').waitFor()
    await s3Row('sub').getByRole('button', { name: 'Expand folder' }).click()
    await s3Row('b.json').waitFor()
    const names = await page.locator('section[aria-label="S3"] tbody .entry-name').allTextContents()
    expect(names.slice(names.indexOf('2026'), names.indexOf('a.txt') + 1)).toEqual(['2026', 'sub', 'b.json', 'a.txt'])

    // Collapse with the keyboard: select the folder, press ArrowLeft.
    await s3Row('sub').click()
    await page.keyboard.press('ArrowLeft')
    await s3Row('b.json').waitFor({ state: 'detached' })
    await s3Row('2026').getByRole('button', { name: 'Collapse folder' }).click()
    await s3Row('a.txt').waitFor({ state: 'detached' })

    // A filter keeps the path to a match inside an expanded folder.
    await s3Row('2026').getByRole('button', { name: 'Expand folder' }).click()
    await page.getByLabel('Filter entries').first().fill('a.txt')
    await s3Row('2026').waitFor()
    await s3Row('a.txt').waitFor()
    await s3Row('sub').waitFor({ state: 'detached' })
    await page.getByLabel('Filter entries').first().fill('')
    await s3Row('2026').getByRole('button', { name: 'Collapse folder' }).click()

    expect(await calls('--delimiter')).toBe(perFolder)
  })

  test('duplicates a folder under a new name with a preview and a server-side copy', async () => {
    await s3Row('2026').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Duplicate folder…' }).click()

    const dialog = page.getByRole('dialog', { name: 'Duplicate folder' })
    await dialog.getByLabel('New folder name').fill('2026-backup')
    await dialog.getByText(/Will copy/).waitFor()
    await expect(dialog.getByText(/Will copy/).textContent()).resolves.toContain('2 objects')
    await dialog.getByRole('button', { name: 'Duplicate' }).click()

    await page.locator('.job.done').first().waitFor()
    const state = await readState()
    expect(Object.keys(state.objects)).toEqual(
      expect.arrayContaining(['alpha-bucket/reports/2026-backup/a.txt', 'alpha-bucket/reports/2026-backup/sub/b.json']),
    )
    expect(
      state.log.some((line) => line.includes('s3://alpha-bucket/reports/2026/ s3://alpha-bucket/reports/2026-backup/ --recursive')),
    ).toBe(true)
    await s3Row('2026-backup').waitFor()
  })

  test('rejects an invalid folder name in the dialog', async () => {
    await s3Row('2026').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Duplicate folder…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Duplicate folder' })
    await dialog.getByLabel('New folder name').fill('a/b')
    await dialog.getByText('The name must not contain "/".').waitFor()
    await expect(dialog.getByRole('button', { name: 'Duplicate' }).isDisabled()).resolves.toBe(true)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
  })

  test('edits a remote file in a new window with highlighting and saves it back', async () => {
    await page.locator('section[aria-label="S3"] .crumb button', { hasText: 'alpha-bucket' }).click()
    await s3Row('notes').dblclick()
    await s3Row('hello.py').waitFor()

    const editorOpened = app.waitForEvent('window')
    await s3Row('hello.py').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Edit in new window' }).click()
    const editor = await editorOpened
    await editor.waitForLoadState('domcontentloaded')

    await editor.locator('.monaco-editor').waitFor()
    await expect(editor.getByLabel('Language').inputValue()).resolves.toBe('python')
    await editor.locator('.mtk1, .mtk2, .mtk3, .mtk4, .mtk5, .mtk6').first().waitFor()

    await editor.locator('.monaco-editor .view-lines').click()
    await editor.keyboard.press('ControlOrMeta+End')
    await editor.keyboard.type('print("edited")')
    await editor.keyboard.press('ControlOrMeta+s')
    await editor.getByText('Saved to S3').waitFor()

    const state = await readState()
    expect(state.objects['alpha-bucket/notes/hello.py']?.body).toContain('print("edited")')
  })

  test('uploads a local file through the real transfer queue and reports the finished job', async () => {
    const localFile = join(workDir, 'upload-me.txt')
    await writeFile(localFile, 'from local')

    const result = await page.evaluate(
      (path) =>
        window.s3man.transfers.enqueue({
          direction: 'upload',
          connection: {},
          bucket: 'alpha-bucket',
          prefix: 'notes',
          items: [{ kind: 'file', name: 'upload-me.txt', path }],
          conflictPolicy: 'overwrite',
        }),
      localFile,
    )

    expect(result.ok).toBe(true)
    await expect.poll(async () => (await readState()).objects['alpha-bucket/notes/upload-me.txt']?.body).toBe('from local')
  })

  test('refuses a relative local path for uploads', async () => {
    const result = await page.evaluate(() =>
      window.s3man.transfers.enqueue({
        direction: 'upload',
        connection: {},
        bucket: 'alpha-bucket',
        prefix: '',
        items: [{ kind: 'file', name: 'x.txt', path: '-rf' }],
        conflictPolicy: 'overwrite',
      }),
    )
    expect(result.ok).toBe(true)
    await expect.poll(async () => page.locator('.job.failed').count()).toBeGreaterThan(0)
  })

  test('sets a local alias for a folder, shows it, filters by it and stores it only in the local config', async () => {
    await page.locator('section[aria-label="S3"] .crumb button', { hasText: 'alpha-bucket' }).click()
    await s3Row('reports').dblclick()
    await s3Row('2026').waitFor()

    await s3Row('2026').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Set alias…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Set alias' })
    await dialog.getByLabel('Alias').fill('DM')
    await dialog.getByRole('button', { name: 'Save' }).click()

    const row = page.locator('section[aria-label="S3"] tbody tr').filter({ has: page.locator('.entry-name', { hasText: /^DM$/ }) })
    await row.waitFor()
    await expect(row.locator('.entry-real').textContent()).resolves.toBe('2026')
    await page.locator('section[aria-label="S3"] .crumb button', { hasText: 'reports' }).waitFor()

    await page.locator('section[aria-label="S3"] input[aria-label="Filter entries"]').fill('dm')
    await row.waitFor()
    await page.locator('section[aria-label="S3"] input[aria-label="Filter entries"]').fill('')

    const config = JSON.parse(await readFile(join(workDir, 'profile', 'aliases.json'), 'utf8')) as { version: number; aliases: unknown[] }
    expect(config).toEqual({ version: 1, aliases: [{ bucket: 'alpha-bucket', prefix: 'reports/2026/', alias: 'DM' }] })
    expect(Object.keys((await readState()).objects).some((key) => key.includes('DM'))).toBe(false)
  })

  test('refuses an alias already used by a sibling folder and keeps the alias after a refresh', async () => {
    await s3Row('2026-backup').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Set alias…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Set alias' })
    await dialog.getByLabel('Alias').fill('dm')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await dialog.getByRole('alert').waitFor()
    await expect(dialog.getByRole('alert').textContent()).resolves.toContain('already uses the alias')
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await page.getByRole('button', { name: 'Refresh' }).first().click()
    await page.locator('section[aria-label="S3"] .entry-name', { hasText: /^DM$/ }).waitFor()
  })

  test('lists aliases in the manager, opens the folder, and removes the alias again', async () => {
    await page.getByRole('button', { name: 'Aliases' }).click()
    const manager = page.getByRole('dialog', { name: 'Folder aliases' })
    await expect(manager.getByText('DM', { exact: true }).isVisible()).resolves.toBe(true)
    await manager.getByRole('button', { name: 'Remove' }).click()
    await manager.getByText(/No aliases yet/).waitFor()
    await manager.getByRole('button', { name: 'Close' }).click()

    await s3Row('2026').waitFor()
    const config = JSON.parse(await readFile(join(workDir, 'profile', 'aliases.json'), 'utf8')) as { aliases: unknown[] }
    expect(config.aliases).toEqual([])
  })
})
