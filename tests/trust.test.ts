import { describe, expect, test } from 'vitest'
import { isTrustedRendererUrl } from '../src/main/trust'

describe('isTrustedRendererUrl', () => {
  const file = { rendererFileUrl: 'file:///app/out/renderer' }
  const dev = { devServerUrl: 'http://localhost:5173' }

  test('accepts pages below the packaged renderer directory', () => {
    expect(isTrustedRendererUrl('file:///app/out/renderer/index.html?view=main', file)).toBe(true)
    expect(isTrustedRendererUrl('file:///app/out/renderer/assets/x.js', file)).toBe(true)
  })

  test('rejects sibling directories that merely share the prefix', () => {
    expect(isTrustedRendererUrl('file:///app/out/renderer-evil/index.html', file)).toBe(false)
    expect(isTrustedRendererUrl('file:///app/out/other/index.html', file)).toBe(false)
  })

  test('accepts only the exact dev server origin', () => {
    expect(isTrustedRendererUrl('http://localhost:5173/?view=editor', dev)).toBe(true)
    expect(isTrustedRendererUrl('http://localhost:5173.evil.example/', dev)).toBe(false)
    expect(isTrustedRendererUrl('http://localhost:5174/', dev)).toBe(false)
    expect(isTrustedRendererUrl('https://localhost:5173/', dev)).toBe(false)
  })

  test('rejects malformed URLs and unrelated schemes', () => {
    expect(isTrustedRendererUrl('not a url', file)).toBe(false)
    expect(isTrustedRendererUrl('https://evil.example/', file)).toBe(false)
    expect(isTrustedRendererUrl('', dev)).toBe(false)
  })

  test('the dev server setting takes precedence over the packaged path', () => {
    expect(isTrustedRendererUrl('file:///app/out/renderer/index.html', { ...file, ...dev })).toBe(false)
  })
})
