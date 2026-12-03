import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './time-tracking/infrastructure/schema.ts',
  out: './drizzle',
});
