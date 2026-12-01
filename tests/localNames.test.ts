import { describe, expect, test } from 'vitest'
import { assertSafeLocalName } from '../src/main/local/names'

describe('assertSafeLocalName', () => {
  test.each(['report.txt', 'a b', '12:30.txt', 'CON.txt-copy', '.hidden'])('accepts %j on macOS and Linux', (name) => {
    expect(() => assertSafeLocalName(name, 'darwin')).not.toThrow()
    expect(() => assertSafeLocalName(name, 'linux')).not.toThrow()
  })

  test.each(['', '.', '..', 'a/b', 'a\\b', 'x\u0000y'])('rejects %j on every platform', (name) => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(() => assertSafeLocalName(name, platform)).toThrowError(expect.objectContaining({ kind: 'invalid-input' }))
    }
  })

  test.each(['12:30.txt', 'a<b', 'a>b', 'q"q', 'a|b', 'a?b', 'a*b', 'name.', 'name ', 'CON', 'nul', 'Com1', 'LPT9.txt', 'aux.tar.gz'])(
    'rejects %j on Windows',
    (name) => {
      expect(() => assertSafeLocalName(name, 'win32')).toThrowError(expect.objectContaining({ kind: 'invalid-input' }))
    },
  )

  test('accepts ordinary Windows names', () => {
    expect(() => assertSafeLocalName('console.log', 'win32')).not.toThrow()
    expect(() => assertSafeLocalName('Report 2026.xlsx', 'win32')).not.toThrow()
  })
})
