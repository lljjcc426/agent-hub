import { availableParallelism } from 'node:os'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.mjs', 'web/workspace-ui/test/**/*.spec.ts'],
    // Shared CI runners execute sandbox, Git, SQLite and provider fixtures concurrently.
    ...(process.env.CI === 'true' && {maxWorkers:Math.min(4,availableParallelism()),testTimeout:20000,hookTimeout:20000}),
  },
})
