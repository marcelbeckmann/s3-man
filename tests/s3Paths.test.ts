import { describe, expect, test } from 'vitest'
import { asFolderPrefix, parentPrefix, s3Uri, validateBucketName, validateFolderName } from '../src/shared/s3Paths'

describe('asFolderPrefix', () => {
  test.each([
    ['', ''],
    ['a', 'a/'],
    ['a/', 'a/'],
    ['/a/b', '/a/b/'],
  ])('%j -> %j', (input, expected) => {
    expect(asFolderPrefix(input)).toBe(expected)
  })
})

describe('parentPrefix', () => {
  test.each([
    ['a/b/c/', 'a/b/'],
    ['a/', ''],
    ['', ''],
    ['/', ''],
    ['a//', 'a/'],
    ['a//b/', 'a//'],
  ])('%j -> %j', (input, expected) => {
    expect(parentPrefix(input)).toBe(expected)
  })
})

test('s3Uri joins bucket and key', () => {
  expect(s3Uri('my-bucket', 'a/b.txt')).toBe('s3://my-bucket/a/b.txt')
  expect(s3Uri('my-bucket', '')).toBe('s3://my-bucket/')
})

describe('validateFolderName', () => {
  test('accepts ordinary names', () => {
    expect(validateFolderName('reports 2026_v2')).toEqual({ ok: true })
  })

  test.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['a/b', 'slash'],
    ['..', 'dots'],
    ['.', 'dots'],
    ['a\u0000b', 'control'],
    ['x'.repeat(1025), 'long'],
  ])('rejects %j (%s)', (name) => {
    const result = validateFolderName(name)
    expect(result.ok).toBe(false)
  })
})

describe('validateBucketName', () => {
  test('accepts valid names', () => {
    expect(validateBucketName('my-bucket.01')).toEqual({ ok: true })
  })
  test.each(['', 'AB', 'a', 'has space', '-start', 'x'.repeat(64)])('rejects %j', (name) => {
    expect(validateBucketName(name).ok).toBe(false)
  })
})
