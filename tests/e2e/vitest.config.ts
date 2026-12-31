import { defineConfig } from 'vitest/config';

const e2eRoot = decodeURIComponent(new URL('.', import.meta.url).pathname).replace(/\/$/, '');
const repoRoot = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const sharedTypesEntry = decodeURIComponent(
  new URL('../../packages/shared-types/src/index.ts', import.meta.url).pathname
);
const sharedTypesSeed = decodeURIComponent(
  new URL('../../packages/shared-types/data/exercises.seed.json', import.meta.url).pathname
);
const scienceEngineEntry = decodeURIComponent(
  new URL('../../packages/science-engine/src/index.ts', import.meta.url).pathname
);

export default defineConfig({
  root: e2eRoot,
  resolve: {
    alias: [
      {
        find: /^@forgestride\/shared-types\/exercises\.seed\.json$/,
        replacement: sharedTypesSeed,
      },
      {
        find: /^@forgestride\/shared-types$/,
        replacement: sharedTypesEntry,
      },
      {
        find: /^@forgestride\/science-engine$/,
        replacement: scienceEngineEntry,
      },
    ],
  },
  server: {
    fs: {
      allow: [repoRoot],
    },
  },
  test: {
    include: ['**/*.test.ts'],
    environment: 'node',
    globals: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    passWithNoTests: false,
  },
});
