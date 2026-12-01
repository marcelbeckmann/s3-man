import { describe, expect, test, vi } from 'vitest'
import type { AwsRunner } from '../src/main/aws/awsRunner'
import { listProfiles, ssoLogin } from '../src/main/aws/profiles'

const runnerReturning = (stdout: string): AwsRunner =>
  Object.assign(vi.fn().mockResolvedValue({ stdout, stderr: '' }), { json: vi.fn() }) as unknown as AwsRunner

describe('listProfiles', () => {
  test('returns one profile per non-empty line', async () => {
    const runner = runnerReturning('default\r\ndev\n\n  prod-sso  \n')
    expect(await listProfiles(runner)).toEqual(['default', 'dev', 'prod-sso'])
    expect(runner).toHaveBeenCalledWith(['configure', 'list-profiles'], {})
  })

  test('returns an empty list when no profiles are configured', async () => {
    expect(await listProfiles(runnerReturning(''))).toEqual([])
  })
})

describe('ssoLogin', () => {
  test('runs aws sso login for the given profile', async () => {
    const runner = runnerReturning('')
    await ssoLogin(runner, 'dev')
    expect(runner).toHaveBeenCalledWith(['sso', 'login'], { profile: 'dev' })
  })

  test('rejects a profile name that could be read as an option', async () => {
    await expect(ssoLogin(runnerReturning(''), '--debug')).rejects.toMatchObject({ kind: 'invalid-input' })
  })
})
