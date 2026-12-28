import path from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Mirrors tsconfig.json's `"@/*": ["./src/*"]` paths so `@/lib/*` and
    // `@/server/*` resolve to the same files under Vitest as under tsc.
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    // Vitest 2.1.9 rejects `--maxWorkers=2` on its own with "options.minThreads
    // and options.maxThreads must not conflict" unless a minimum is also set, so
    // the floor is pinned here to keep the worker cap passed on the command line.
    minWorkers: 1,
    // Component suites need a DOM; every other suite stays in the node
    // environment, which is what the server modules are built for.
    environmentMatchGlobs: [['tests/components/**', 'jsdom']],
    // The placeholder environment loads first so `src/lib/env.ts` parses at
    // import time; the jest-dom matchers register afterwards for every suite.
    setupFiles: ['./tests/support/test-env.ts', './vitest.setup.ts'],
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/server/**/*.ts', 'src/lib/**/*.ts'],
      exclude: ['**/*.d.ts'],
      thresholds: {
        lines: 80,
      },
    },
  },
});
