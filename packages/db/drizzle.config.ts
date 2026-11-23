import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/schema/index.ts',
  out: './migrations',
  // Must match the runtime setting in src/client.ts.
  casing: 'snake_case',
  strict: true,
  verbose: true,
});
