import type { z } from 'zod'
import type { IpcResult } from '../../shared/ipc'
import { AwsError } from '../aws/awsRunner'
import { LocalFsError } from '../local/fs'

export interface ErrorLogger {
  error(message: string, details?: unknown): void
}

const INVALID_REQUEST_MESSAGE = 'The request was invalid.'
const UNEXPECTED_MESSAGE = 'Something went wrong. Please try again.'

function failure(kind: string, message: string): IpcResult<never> {
  return { ok: false, error: { kind, message } }
}

function toFailure(error: unknown, logger: ErrorLogger): IpcResult<never> {
  if (error instanceof AwsError) {
    logger.error('AWS CLI call failed', { kind: error.kind, stderr: error.stderr })
    return failure(error.kind, error.message)
  }
  if (error instanceof LocalFsError) return failure(error.kind, error.message)
  logger.error('Unexpected error in IPC handler', error)
  return failure('unknown', UNEXPECTED_MESSAGE)
}

/** Validates the raw IPC payload, runs the handler and wraps the outcome in an IpcResult. */
export function createHandler<S extends z.ZodTypeAny, T>(
  schema: S,
  handler: (input: z.output<S>) => Promise<T>,
  logger: ErrorLogger,
): (raw: unknown) => Promise<IpcResult<T>> {
  return async (raw) => {
    const parsed = schema.safeParse(raw)
    if (!parsed.success) return failure('invalid-input', INVALID_REQUEST_MESSAGE)
    try {
      return { ok: true, data: await handler(parsed.data) }
    } catch (error) {
      return toFailure(error, logger)
    }
  }
}
