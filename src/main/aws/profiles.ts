import type { AwsRunner } from './awsRunner'
import { AwsError, PROFILE_PATTERN } from './awsRunner'

export async function listProfiles(aws: AwsRunner): Promise<readonly string[]> {
  const { stdout } = await aws(['configure', 'list-profiles'], {})
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** Opens the browser-based SSO flow; resolves once the user has finished logging in. */
export async function ssoLogin(aws: AwsRunner, profile: string): Promise<void> {
  if (!PROFILE_PATTERN.test(profile)) throw new AwsError('invalid-input', 'Invalid AWS profile name.')
  await aws(['sso', 'login'], { profile })
}
