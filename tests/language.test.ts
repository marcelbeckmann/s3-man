import { describe, expect, test } from 'vitest'
import { detectLanguage, type LanguageInfo } from '../src/shared/language'

const languages: readonly LanguageInfo[] = [
  { id: 'plaintext', extensions: ['.txt'] },
  { id: 'javascript', extensions: ['.js', '.mjs'] },
  { id: 'typescript', extensions: ['.ts'] },
  { id: 'json', extensions: ['.json'] },
  { id: 'shell', extensions: ['.sh'], firstLine: '^#!.*\\b(bash|zsh|sh)\\b' },
  { id: 'python', extensions: ['.py'], firstLine: '^#!.*\\bpython' },
  { id: 'dockerfile', extensions: ['.dockerfile'], filenames: ['Dockerfile'] },
  { id: 'ini', extensions: ['.ini'], filenames: ['.gitconfig'] },
  { id: 'markdown', extensions: ['.md'] },
  { id: 'xml', extensions: ['.xml'] },
  { id: 'xmlish', extensions: ['.config.xml'] },
]

describe('detectLanguage', () => {
  test.each([
    ['app.ts', 'typescript'],
    ['APP.JS', 'javascript'],
    ['data.json', 'json'],
    ['README.md', 'markdown'],
    ['notes.txt', 'plaintext'],
  ])('detects %s as %s from the extension', (name, expected) => {
    expect(detectLanguage(name, '', languages)).toBe(expected)
  })

  test('prefers an exact filename over its extension', () => {
    expect(detectLanguage('Dockerfile', '', languages)).toBe('dockerfile')
    expect(detectLanguage('.gitconfig', '', languages)).toBe('ini')
  })

  test('prefers the longest matching extension', () => {
    expect(detectLanguage('web.config.xml', '', languages)).toBe('xmlish')
  })

  test('uses the shebang when there is no known extension', () => {
    expect(detectLanguage('deploy', '#!/usr/bin/env bash', languages)).toBe('shell')
    expect(detectLanguage('tool', '#!/usr/bin/python3', languages)).toBe('python')
  })

  test('falls back to plaintext for unknown files', () => {
    expect(detectLanguage('mystery.zzz', 'just text', languages)).toBe('plaintext')
    expect(detectLanguage('LICENSE', '', languages)).toBe('plaintext')
  })

  test('ignores an invalid first-line pattern instead of throwing', () => {
    const broken: readonly LanguageInfo[] = [{ id: 'x', firstLine: '(' }]
    expect(detectLanguage('file', 'text', broken)).toBe('plaintext')
  })

  test('handles keys with directories', () => {
    expect(detectLanguage('a/b/c/script.py', '', languages)).toBe('python')
  })
})
