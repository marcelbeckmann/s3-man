import { asFolderPrefix, type Validation } from './s3Paths'

export const MAX_ALIAS_LENGTH = 100
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** A local display name for one S3 folder, identified by bucket and full folder prefix. */
export interface AliasRecord {
  readonly bucket: string
  readonly prefix: string
  readonly alias: string
}

export function validateAlias(alias: string): Validation {
  const trimmed = alias.trim()
  if (trimmed === '') return { ok: false, reason: 'The alias must not be empty.' }
  if (trimmed.length > MAX_ALIAS_LENGTH) return { ok: false, reason: `The alias must be at most ${MAX_ALIAS_LENGTH} characters.` }
  if (CONTROL_CHARS.test(trimmed)) return { ok: false, reason: 'The alias contains control characters.' }
  return { ok: true }
}

/** Lookup key shared by the main process and the renderer. */
export function aliasKey(bucket: string, prefix: string): string {
  return `${bucket}/${asFolderPrefix(prefix)}`
}
