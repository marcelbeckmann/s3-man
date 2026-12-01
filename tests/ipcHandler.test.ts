import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { AwsError } from '../src/main/aws/awsRunner'
import { createHandler, type ErrorLogger } from '../src/main/ipc/handler'
import { LocalFsError } from '../src/main/local/fs'

const schema = z.object({ name: z.string().min(1) })
const logger = (): ErrorLogger => ({ error: vi.fn() })

describe('createHandler', () => {
  test('returns ok with the data for valid input', async () => {
    const handler = createHandler(schema, async ({ name }) => `hi ${name}`, logger())
    expect(await handler({ name: 'x' })).toEqual({ ok: true, data: 'hi x' })
  })

  test('rejects invalid input without calling the handler', async () => {
    const fn = vi.fn()
    const handler = createHandler(schema, fn, logger())

    expect(await handler({ name: '' })).toEqual({ ok: false, error: { kind: 'invalid-input', message: 'The request was invalid.' } })
    expect(await handler(undefined)).toMatchObject({ ok: false })
    expect(fn).not.toHaveBeenCalled()
  })

  test('passes typed AWS errors through with their kind and friendly message', async () => {
    const handler = createHandler(
      schema,
      async () => {
        throw new AwsError('access-denied', 'Access denied for this operation.', 'raw stderr with secrets')
      },
      logger(),
    )
    expect(await handler({ name: 'x' })).toEqual({
      ok: false,
      error: { kind: 'access-denied', message: 'Access denied for this operation.' },
    })
  })

  test('passes local filesystem errors through', async () => {
    const handler = createHandler(
      schema,
      async () => {
        throw new LocalFsError('not-found', 'The folder does not exist.')
      },
      logger(),
    )
    expect(await handler({ name: 'x' })).toEqual({ ok: false, error: { kind: 'not-found', message: 'The folder does not exist.' } })
  })

  test('hides unexpected error details from the renderer but logs them', async () => {
    const log = logger()
    const handler = createHandler(
      schema,
      async () => {
        throw new Error('ENOENT /Users/someone/secret/path')
      },
      log,
    )

    const result = await handler({ name: 'x' })

    expect(result).toEqual({ ok: false, error: { kind: 'unknown', message: 'Something went wrong. Please try again.' } })
    expect(log.error).toHaveBeenCalledTimes(1)
  })

  test('logs the raw CLI stderr of AWS errors for diagnostics', async () => {
    const log = logger()
    const handler = createHandler(
      schema,
      async () => {
        throw new AwsError('unknown', 'The AWS CLI failed.', 'boom details')
      },
      log,
    )
    await handler({ name: 'x' })
    expect(log.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ stderr: 'boom details' }))
  })
})
