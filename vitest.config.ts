import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve(process.cwd(), 'src/shared') } },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: { provider: 'v8', include: ['src/main/**', 'src/shared/**', 'src/renderer/lib/**'],
      // Electron entry points without logic of their own; exercised by the end-to-end tests.
      exclude: ['src/main/index.ts', 'src/main/windows.ts'], thresholds: { lines: 80, functions: 80, branches: 80 } },
  },
})
