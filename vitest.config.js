import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.js'],
    exclude: [
      'node_modules/**',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.js'],
      exclude: [
        'src/zTrM.js',
        'bootstrap.js',
        'tests/**',
      ],
      thresholds: {
        // The scoped critical-module thresholds below remove those files from
        // Vitest's remaining global pool. UI/host adapters are exercised in
        // the live-host phase, so keep a modest floor for that residual pool.
        statements: 30,
        branches: 70,
        functions: 70,
        lines: 30,
        'src/sync/**': {
          statements: 75,
          branches: 65,
          functions: 75,
          lines: 75,
        },
        'src/remarkable/rm-client.js': {
          statements: 40,
          branches: 50,
          functions: 20,
          lines: 40,
        },
        'src/remarkable/rm-auth.js': {
          statements: 35,
          branches: 45,
          functions: 45,
          lines: 35,
        },
        'src/zotero/credential-store.js': {
          statements: 80,
          branches: 65,
          functions: 80,
          lines: 80,
        },
        'src/core/transaction-log.js': {
          statements: 85,
          branches: 85,
          functions: 85,
          lines: 85,
        },
      },
    },
  },
});
