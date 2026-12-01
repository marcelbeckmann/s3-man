/// <reference types="vite/client" />
import type { S3ManApi } from '../shared/ipc'

declare global {
  interface Window {
    readonly s3man: S3ManApi
  }
}
