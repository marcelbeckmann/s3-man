import { describe, expect, test } from 'vitest'
import { fileIsExecutable, locateAwsBinary } from '../src/main/aws/locate'

const existing =
  (...paths: string[]) =>
  async (path: string) =>
    paths.includes(path)

describe('locateAwsBinary', () => {
  test('finds the Homebrew install on Apple Silicon macOS', async () => {
    expect(await locateAwsBinary({ platform: 'darwin', env: {}, exists: existing('/opt/homebrew/bin/aws') })).toBe('/opt/homebrew/bin/aws')
  })

  test('finds the official macOS package install', async () => {
    expect(await locateAwsBinary({ platform: 'darwin', env: {}, exists: existing('/usr/local/bin/aws') })).toBe('/usr/local/bin/aws')
  })

  test('prefers the first existing candidate', async () => {
    const exists = existing('/opt/homebrew/bin/aws', '/usr/local/bin/aws')
    expect(await locateAwsBinary({ platform: 'darwin', env: {}, exists })).toBe('/opt/homebrew/bin/aws')
  })

  test('finds the Windows installer location from the environment', async () => {
    const path = 'C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe'
    expect(await locateAwsBinary({ platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' }, exists: existing(path) })).toBe(path)
  })

  test('falls back to a PATH lookup when nothing is found', async () => {
    expect(await locateAwsBinary({ platform: 'darwin', env: {}, exists: existing() })).toBe('aws')
    expect(await locateAwsBinary({ platform: 'win32', env: {}, exists: existing() })).toBe('aws')
  })
})

describe('fileIsExecutable', () => {
  test('is true for an executable file and false for a missing path', async () => {
    expect(await fileIsExecutable(process.execPath)).toBe(true)
    expect(await fileIsExecutable('/nonexistent/path/aws')).toBe(false)
  })
})
