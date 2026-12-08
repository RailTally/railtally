import { defineConfig } from 'vitest/config';

// GitHub's Windows runners are sometimes very slow: tests that spawn a server or a child
// process have taken 10-35 s there (v0.3.4 tag build), so CI gets longer limits.
const ci = Boolean(process.env.CI);

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}'],
    testTimeout: ci ? 60_000 : 5_000,
    hookTimeout: ci ? 60_000 : 10_000,
  },
});
