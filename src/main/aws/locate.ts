import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'

const PATH_LOOKUP = 'aws'

export interface LocateOptions {
  readonly platform: NodeJS.Platform
  readonly env: Readonly<Record<string, string | undefined>>
  readonly exists: (path: string) => Promise<boolean>
}

export const fileIsExecutable = (path: string): Promise<boolean> =>
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  )

function candidates(platform: NodeJS.Platform, env: LocateOptions['env']): readonly string[] {
  if (platform === 'darwin') return ['/opt/homebrew/bin/aws', '/usr/local/bin/aws', '/usr/local/aws-cli/aws']
  if (platform === 'win32') {
    const roots = [env['ProgramFiles'], env['ProgramFiles(x86)']].filter((root): root is string => Boolean(root))
    return roots.map((root) => join(root, 'Amazon', 'AWSCLIV2', 'aws.exe').replace(/\//g, '\\'))
  }
  return ['/usr/local/bin/aws', '/usr/bin/aws']
}

/**
 * Apps started from Finder or the Start menu do not inherit the shell PATH, so well-known
 * install locations are checked before falling back to a plain PATH lookup.
 */
export async function locateAwsBinary(options: LocateOptions): Promise<string> {
  for (const candidate of candidates(options.platform, options.env)) {
    if (await options.exists(candidate)) return candidate
  }
  return PATH_LOOKUP
}
