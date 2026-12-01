import { validateFolderName } from '../../shared/s3Paths'
import { AwsError } from '../aws/awsRunner'

const WINDOWS_FORBIDDEN_CHARS = /[<>:"|?*]/
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

function invalid(reason: string): AwsError {
  return new AwsError('invalid-input', reason)
}

/**
 * Item names become a single path segment on disk or in a key: no separators or dot segments,
 * and on Windows also no characters or names the file system treats specially.
 */
export function assertSafeLocalName(name: string, platform: NodeJS.Platform = process.platform): void {
  const check = validateFolderName(name)
  if (!check.ok) throw invalid(check.reason)
  if (name.includes('\\')) throw invalid('The name must not contain "\\".')
  if (platform !== 'win32') return
  if (WINDOWS_FORBIDDEN_CHARS.test(name)) throw invalid('The name contains characters Windows does not allow.')
  if (/[. ]$/.test(name)) throw invalid('Windows does not allow names that end with a dot or a space.')
  if (WINDOWS_RESERVED_NAMES.test(name)) throw invalid('The name is reserved by Windows.')
}
