import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

// Smoke test of a packaged build. Point S3MAN_E2E_EXECUTABLE at the app binary, e.g.
// "dist/mac-arm64/S3 Man.app/Contents/MacOS/S3 Man". HOME is a throwaway directory so the real
// AWS CLI finds no credentials and can never touch an actual account.
const executablePath = process.env['S3MAN_E2E_EXECUTABLE']

const AWS_ENV_PREFIX = 'AWS_'

function withoutAwsCredentials(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith(AWS_ENV_PREFIX)),
  )
}

describe.skipIf(!executablePath)('packaged app', () => {
  let app: ElectronApplication
  let home: string

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 's3man-packaged-'))
    app = await electron.launch({
      executablePath: executablePath!,
      args: [`--user-data-dir=${join(home, 'profile')}`],
      env: { ...withoutAwsCredentials(process.env), HOME: home, USERPROFILE: home },
    })
  })

  afterAll(async () => {
    await app?.close()
    await rm(home, { recursive: true, force: true })
  })

  test('loads from the packaged files with the preload bridge and a strict CSP', async () => {
    const page = await app.firstWindow()
    await page.getByRole('region', { name: 'S3' }).waitFor()
    await page.getByRole('region', { name: 'Local files' }).waitFor()

    expect(await page.evaluate(() => typeof window.s3man.s3.list)).toBe('function')
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toContain('unsafe-eval')
  })

  test('shows a friendly sign-in message when the CLI has no credentials', async () => {
    const page = await app.firstWindow()
    const banner = page.locator('section[aria-label="S3"] .banner.error')
    await banner.waitFor()
    await expect(banner.textContent()).resolves.toMatch(/credentials|installed|AWS CLI/i)
  })

  test('has no unsandboxed Node access in the page', async () => {
    const page = await app.firstWindow()
    const globals = await page.evaluate(() => ({
      require: typeof (window as unknown as { require?: unknown }).require,
      process: typeof (window as unknown as { process?: unknown }).process,
    }))
    expect(globals).toEqual({ require: 'undefined', process: 'undefined' })
  })
})
