import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    // Integration suites share one database (TEST_MONGODB_URI or a single in-memory
    // replica set), so running test files concurrently causes flaky server-selection
    // timeouts and cross-suite data collisions.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 300000
  }
});
