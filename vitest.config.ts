import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node', // DOM tests opt in with: // @vitest-environment happy-dom
    passWithNoTests: true,
  },
});
