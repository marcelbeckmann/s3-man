import { describe, expect, test } from 'vitest'
import { createAwsRunner } from '../src/main/aws/awsRunner'

// Uses the real child-process spawner with Node as a stand-in for the aws binary.
const run = createAwsRunner({ bin: process.execPath })

describe('default exec', () => {
  test('passes shell metacharacters through as literal arguments', async () => {
    const hostile = '$(echo pwned); `id` "q" & |'

    const { stdout } = await run(['-p', 'JSON.stringify(process.argv.slice(1))', hostile], {})

    expect(JSON.parse(stdout)).toEqual([hostile])
  })

  test('maps a failing process stderr to a typed error', async () => {
    const failing = ['-e', 'process.stderr.write("An error occurred (AccessDenied) when calling X");process.exit(2)']

    await expect(run(failing, {})).rejects.toMatchObject({ kind: 'access-denied' })
  })

  test('reports a missing binary as cli-missing', async () => {
    const missing = createAwsRunner({ bin: '/nonexistent/path/to/aws-binary' })

    await expect(missing(['s3', 'ls'], {})).rejects.toMatchObject({ kind: 'cli-missing' })
  })

  test('runs the CLI with UTF-8 forced for stdio', async () => {
    const { stdout } = await run(['-p', 'process.env.PYTHONUTF8 + "|" + process.env.AWS_CLI_FILE_ENCODING'], {})

    expect(stdout.trim()).toBe('1|UTF-8')
  })

  test('falls back to the error message when stderr is empty', async () => {
    await expect(run(['-e', 'process.exit(3)'], {})).rejects.toMatchObject({ kind: 'unknown' })
  })
})

describe('cancellation', () => {
  test('aborting kills the process and reports a cancelled error', async () => {
    const controller = new AbortController()
    const pending = run(['-e', 'setTimeout(() => {}, 30000)'], {}, { signal: controller.signal })

    controller.abort()

    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
  })

  test('an already-aborted signal fails fast', async () => {
    await expect(run(['-e', '0'], {}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: 'cancelled' })
  })
})
