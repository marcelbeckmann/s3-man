const MAX_KEY_BYTES = 1024
const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export type Validation = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export function asFolderPrefix(prefix: string): string {
  if (prefix === '') return ''
  return prefix.endsWith('/') ? prefix : `${prefix}/`
}

export function parentPrefix(prefix: string): string {
  const folder = asFolderPrefix(prefix)
  if (folder === '' || folder === '/') return ''
  const previousSlash = folder.lastIndexOf('/', folder.length - 2)
  return previousSlash < 0 ? '' : folder.slice(0, previousSlash + 1)
}

export function s3Uri(bucket: string, key: string): string {
  return `s3://${bucket}/${key}`
}

export function validateFolderName(name: string): Validation {
  if (name.trim() === '') return { ok: false, reason: 'The name must not be empty.' }
  if (name.includes('/')) return { ok: false, reason: 'The name must not contain "/".' }
  if (name === '.' || name === '..') return { ok: false, reason: 'The name must not be "." or "..".' }
  if (CONTROL_CHARS.test(name)) return { ok: false, reason: 'The name contains control characters.' }
  if (new TextEncoder().encode(name).length > MAX_KEY_BYTES) return { ok: false, reason: 'The name is too long.' }
  return { ok: true }
}

export function validateBucketName(name: string): Validation {
  return BUCKET_NAME_PATTERN.test(name) && !name.includes('..') ? { ok: true } : { ok: false, reason: 'Invalid bucket name.' }
}

export function validateKey(key: string): Validation {
  if (key === '') return { ok: false, reason: 'The object key must not be empty.' }
  if (CONTROL_CHARS.test(key)) return { ok: false, reason: 'The object key contains control characters.' }
  if (new TextEncoder().encode(key).length > MAX_KEY_BYTES) return { ok: false, reason: 'The object key is too long.' }
  return { ok: true }
}
