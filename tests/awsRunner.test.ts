import { describe, expect, test, vi } from 'vitest'
import { AwsError, createAwsRunner, mapAwsFailure } from '../src/main/aws/awsRunner'

const ok = (stdout: string) => vi.fn().mockResolvedValue({ stdout, stderr: '' })

describe('createAwsRunner', () => {
  test('passes args as an array to the aws binary without a shell', async () => {
    const exec = ok('{}')
    const run = createAwsRunner({ bin: 'aws', exec })

    await run(['s3api', 'list-buckets'], {})

    expect(exec).toHaveBeenCalledTimes(1)
    const [bin, args] = exec.mock.calls[0]!
    expect(bin).toBe('aws')
    expect(args).toEqual(['s3api', 'list-buckets'])
  })

  test('appends profile, region and endpoint flags from the connection', async () => {
    const exec = ok('{}')
    const run = createAwsRunner({ bin: 'aws', exec })

    await run(['s3api', 'list-buckets'], { profile: 'dev', region: 'eu-central-1', endpointUrl: 'http://localhost:4566' })

    expect(exec.mock.calls[0]![1]).toEqual([
      's3api',
      'list-buckets',
      '--profile=dev',
      '--region=eu-central-1',
      '--endpoint-url=http://localhost:4566',
    ])
  })

  test('keeps hostile key names as a single argument', async () => {
    const exec = ok('')
    const run = createAwsRunner({ bin: 'aws', exec })
    const evil = 's3://b/$(rm -rf ~); `x` "y"'

    await run(['s3', 'cp', evil, '-'], {})

    expect(exec.mock.calls[0]![1]).toContain(evil)
  })

  test('throws AwsError cli-missing when the binary is not found', async () => {
    const exec = vi.fn().mockRejectedValue(Object.assign(new Error('spawn aws ENOENT'), { code: 'ENOENT' }))
    const run = createAwsRunner({ bin: 'aws', exec })

    await expect(run(['s3api', 'list-buckets'], {})).rejects.toMatchObject({ kind: 'cli-missing' })
  })

  test('maps stderr of a failed command to an AwsError', async () => {
    const exec = vi.fn().mockRejectedValue(
      Object.assign(new Error('failed'), {
        code: 254,
        stderr: 'An error occurred (AccessDenied) when calling the ListObjectsV2 operation: Access Denied',
      }),
    )
    const run = createAwsRunner({ bin: 'aws', exec })

    const err = await run(['s3api', 'list-objects-v2'], {}).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(AwsError)
    expect(err).toMatchObject({ kind: 'access-denied' })
  })

  test('parses JSON output via runJson', async () => {
    const run = createAwsRunner({ bin: 'aws', exec: ok('{"Buckets":[]}') })

    await expect(run.json(['s3api', 'list-buckets'], {})).resolves.toEqual({ Buckets: [] })
  })

  test('runJson throws unknown AwsError on malformed output', async () => {
    const run = createAwsRunner({ bin: 'aws', exec: ok('not json') })

    await expect(run.json(['s3api', 'list-buckets'], {})).rejects.toMatchObject({ kind: 'unknown' })
  })
})

describe('mapAwsFailure', () => {
  test.each([
    ['Error loading SSO Token: Token for dev does not exist', 'auth-expired'],
    ['The SSO session associated with this profile has expired or is otherwise invalid', 'auth-expired'],
    ['An error occurred (ExpiredToken) when calling the X operation', 'auth-expired'],
    ['An error occurred (AccessDenied) when calling', 'access-denied'],
    ['An error occurred (NoSuchBucket) when calling', 'not-found'],
    ['An error occurred (404) when calling the HeadObject operation: Not Found', 'not-found'],
    ['Unable to locate credentials. You can configure credentials by running "aws configure".', 'auth-expired'],
    ['something odd', 'unknown'],
  ])('%s -> %s', (stderr, kind) => {
    expect(mapAwsFailure(stderr).kind).toBe(kind)
  })
})

describe('connection validation', () => {
  const run = createAwsRunner({ bin: 'aws', exec: ok('{}') })

  test.each([
    [{ profile: '--debug' }],
    [{ profile: 'dev prod' }],
    [{ region: '--x' }],
    [{ region: 'Europe' }],
    [{ endpointUrl: 'file:///etc/passwd' }],
    [{ endpointUrl: 'not a url' }],
    [{ endpointUrl: '--profile=x' }],
  ])('rejects %j', async (connection) => {
    await expect(run(['s3api', 'list-buckets'], connection)).rejects.toMatchObject({ kind: 'invalid-input' })
  })

  test.each([
    [{ profile: 'my-sso_profile.1' }],
    [{ region: 'us-gov-west-1' }],
    [{ region: 'cn-north-1' }],
    [{ endpointUrl: 'https://s3.example.com:9000' }],
  ])('accepts %j', async (connection) => {
    await expect(run(['s3api', 'list-buckets'], connection)).resolves.toBeDefined()
  })
})

describe('error classification by AWS error code', () => {
  test.each([
    [
      'An error occurred (NoSuchKey) when calling the GetObject operation: The specified key does not exist. Forbidden/AccessDenied.txt',
      'not-found',
    ],
    ['An error occurred (404) when calling the HeadObject operation: Not Found: sso/config', 'not-found'],
    ['An error occurred (AccessDenied) when calling the ListObjectsV2 operation: Access Denied', 'access-denied'],
    ['An error occurred (InvalidAccessKeyId) when calling the X operation', 'auth-expired'],
    ['An error occurred (SignatureDoesNotMatch) when calling the X operation', 'auth-expired'],
    ['An error occurred (ParamValidation): argument --prefix: expected one argument', 'invalid-input'],
    ['Error loading SSO Token: Token for dev does not exist', 'auth-expired'],
    ['Could not connect to the endpoint URL: "https://s3.eu-central-1.amazonaws.com/sso/"', 'unknown'],
    ['download failed: s3://bkt/x to /home/sso/file An error occurred (AccessDenied)', 'access-denied'],
  ])('%s -> %s', (stderr, kind) => {
    expect(mapAwsFailure(stderr).kind).toBe(kind)
  })
})
