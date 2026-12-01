import type { IpcResult } from '../shared/ipc'

export class ApiError extends Error {
  readonly kind: string

  constructor(kind: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
  }
}

/** Unwraps the IPC envelope; failures become an ApiError carrying a user-friendly message. */
export async function call<T>(request: Promise<IpcResult<T>>): Promise<T> {
  const result = await request
  if (!result.ok) throw new ApiError(result.error.kind, result.error.message)
  return result.data
}

export function describeError(error: unknown): { readonly kind: string; readonly message: string } {
  if (error instanceof ApiError) return { kind: error.kind, message: error.message }
  return { kind: 'unknown', message: 'Something went wrong. Please try again.' }
}

export const api = (): Window['s3man'] => window.s3man
