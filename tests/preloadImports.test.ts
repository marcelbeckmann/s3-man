import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'

// A sandboxed preload can only require "electron"; any other runtime import silently disables the whole bridge.
const ALLOWED_RUNTIME_IMPORTS = new Set(['electron', '../shared/channels'])

describe('preload script', () => {
  test('has no runtime imports other than electron and the dependency-free channel list', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/preload/index.ts'), 'utf8')
    const runtimeImports = [...source.matchAll(/^import\s+(?!type\b)[^;]*?from\s+'([^']+)'/gm)].map((match) => match[1])

    expect(runtimeImports.length).toBeGreaterThan(0)
    for (const specifier of runtimeImports) expect(ALLOWED_RUNTIME_IMPORTS.has(specifier!)).toBe(true)
  })

  test('channels module has no imports at all', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/shared/channels.ts'), 'utf8')
    expect(source).not.toMatch(/^import\s/m)
  })
})
