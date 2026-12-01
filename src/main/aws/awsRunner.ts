import { execFile } from 'node:child_process'
import type { AwsConnection, AwsErrorKind } from '../../shared/types'

const MAX_BUFFER_BYTES = 64 * 1024 * 1024
const DEFAULT_AWS_BIN = 'aws'
export const PROFILE_PATTERN = /^[A-Za-z0-9][\w.@+=,-]{0,127}$/
const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d+$/
const UTF8_ENV = { PYTHONUTF8: '1', AWS_CLI_FILE_ENCODING: 'UTF-8' } as const

export class AwsError extends Error {
  readonly kind: AwsErrorKind
  readonly stderr: string

  constructor(kind: AwsErrorKind, message: string, stderr = '') {
    super(message)
    this.name = 'AwsError'
    this.kind = kind
    this.stderr = stderr
  }
}

export interface ExecResult {
  readonly stdout: string
  readonly stderr: string
}

export interface AwsCallOptions {
  readonly signal?: AbortSignal
}

export type ExecFn = (bin: string, args: readonly string[], options?: AwsCallOptions) => Promise<ExecResult>

/** Spread into a runner call so the options argument is only present when there is a signal. */
export function withSignal(signal: AbortSignal | undefined): [] | [AwsCallOptions] {
  return signal ? [{ signal }] : []
}

const KIND_MESSAGES: Readonly<Record<Exclude<AwsErrorKind, 'cli-missing' | 'cancelled' | 'unknown'>, string>> = {
  'auth-expired': 'AWS credentials are missing or expired. Please log in again.',
  'access-denied': 'Access denied for this operation.',
  'not-found': 'The bucket or object was not found.',
  'invalid-input': 'The request was rejected as invalid.',
}

/** Classification uses the CLI's own error code, never free text such as object keys or paths. */
const CODE_KINDS: Readonly<Record<string, keyof typeof KIND_MESSAGES>> = {
  ExpiredToken: 'auth-expired',
  InvalidToken: 'auth-expired',
  TokenRefreshRequired: 'auth-expired',
  InvalidAccessKeyId: 'auth-expired',
  InvalidClientTokenId: 'auth-expired',
  SignatureDoesNotMatch: 'auth-expired',
  AccessDenied: 'access-denied',
  AllAccessDisabled: 'access-denied',
  '403': 'access-denied',
  NoSuchBucket: 'not-found',
  NoSuchKey: 'not-found',
  NotFound: 'not-found',
  '404': 'not-found',
  InvalidBucketName: 'invalid-input',
  InvalidArgument: 'invalid-input',
  ValidationError: 'invalid-input',
  ParamValidation: 'invalid-input',
}

const ERROR_CODE_PATTERN = /An error occurred \(([^)]+)\)/
/** Errors the CLI prints without an error code (credential resolution happens before any request). */
const CODELESS_AUTH_PATTERNS: readonly RegExp[] = [
  /Unable to locate credentials/i,
  /Error loading SSO Token/i,
  /SSO session .*(expired|invalid)/i,
  /Token has expired/i,
]

export function mapAwsFailure(stderr: string): AwsError {
  const code = ERROR_CODE_PATTERN.exec(stderr)?.[1]
  const kind =
    code !== undefined ? CODE_KINDS[code] : CODELESS_AUTH_PATTERNS.some((pattern) => pattern.test(stderr)) ? 'auth-expired' : undefined
  return kind ? new AwsError(kind, KIND_MESSAGES[kind], stderr) : new AwsError('unknown', stderr.trim() || 'The AWS CLI failed.', stderr)
}

const defaultExec: ExecFn = (bin, args, callOptions) =>
  new Promise((resolve, reject) => {
    const options = {
      maxBuffer: MAX_BUFFER_BYTES,
      windowsHide: true,
      env: { ...process.env, ...UTF8_ENV },
      ...(callOptions?.signal ? { signal: callOptions.signal } : {}),
    }
    execFile(bin, [...args], options, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stderr }))
        return
      }
      resolve({ stdout, stderr })
    })
  })

function invalidConnection(reason: string): AwsError {
  return new AwsError('invalid-input', reason)
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Values are passed as "--flag=value" so a value can never be read as a separate option,
 * and they are validated because they may originate in the renderer.
 */
function connectionFlags(connection: AwsConnection): readonly string[] {
  const { profile, region, endpointUrl } = connection
  if (profile && !PROFILE_PATTERN.test(profile)) throw invalidConnection('Invalid AWS profile name.')
  if (region && !REGION_PATTERN.test(region)) throw invalidConnection('Invalid AWS region.')
  if (endpointUrl && !isHttpUrl(endpointUrl)) throw invalidConnection('The endpoint URL must be http or https.')
  return [
    ...(profile ? [`--profile=${profile}`] : []),
    ...(region ? [`--region=${region}`] : []),
    ...(endpointUrl ? [`--endpoint-url=${endpointUrl}`] : []),
  ]
}

export interface AwsRunnerOptions {
  readonly bin?: string
  readonly exec?: ExecFn
}

export interface AwsRunner {
  (args: readonly string[], connection: AwsConnection, options?: AwsCallOptions): Promise<ExecResult>
  json(args: readonly string[], connection: AwsConnection, options?: AwsCallOptions): Promise<unknown>
}

export function createAwsRunner(options: AwsRunnerOptions = {}): AwsRunner {
  const bin = options.bin ?? DEFAULT_AWS_BIN
  const exec = options.exec ?? defaultExec

  const run = async (args: readonly string[], connection: AwsConnection, callOptions?: AwsCallOptions): Promise<ExecResult> => {
    const flags = connectionFlags(connection)
    try {
      return await exec(bin, [...args, ...flags], callOptions)
    } catch (error) {
      const failure = error as { code?: unknown; name?: string; stderr?: unknown; message?: string }
      if (failure.name === 'AbortError' || failure.code === 'ABORT_ERR') {
        throw new AwsError('cancelled', 'The operation was cancelled.')
      }
      if (failure.code === 'ENOENT') {
        throw new AwsError('cli-missing', 'The AWS CLI was not found. Install AWS CLI v2 and restart the app.')
      }
      throw mapAwsFailure(typeof failure.stderr === 'string' ? failure.stderr : (failure.message ?? ''))
    }
  }

  const runJson = async (args: readonly string[], connection: AwsConnection, callOptions?: AwsCallOptions): Promise<unknown> => {
    const { stdout } = await run([...args, '--output', 'json'], connection, callOptions)
    try {
      return stdout.trim() === '' ? {} : JSON.parse(stdout)
    } catch {
      throw new AwsError('unknown', 'The AWS CLI returned output that could not be parsed.', stdout.slice(0, 500))
    }
  }

  return Object.assign(run, { json: runJson })
}
