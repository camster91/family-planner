module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  // Component tests are .test.tsx and opt into jsdom with a @jest-environment docblock.
  testMatch: ['<rootDir>/src/**/__tests__/**/*.test.ts', '<rootDir>/src/**/__tests__/**/*.test.tsx'],
  modulePathIgnorePatterns: ['<rootDir>/.next/', '<rootDir>/.open-next/', '<rootDir>/.wrangler/', '<rootDir>/src/generated/cloudflare-read/'],
  moduleNameMapper: {
    '\\.module\\.css$': '<rootDir>/src/__tests__/helpers/css-module.js',
    // Keep Jest on its CommonJS test boundary. The production OpenNext
    // package is ESM-only and is loaded by the Worker runtime, not Node's
    // ts-jest runner.
    '^@opennextjs/cloudflare$': '<rootDir>/src/__tests__/helpers/opennext-cloudflare.js',
    // The generated D1 read client (`npm run cloudflare:generate:reads`) is
    // outside the module path (see modulePathIgnorePatterns) so Jest never
    // crawls it; D1 harness tests reach it through this explicit mapping.
    '^@/generated/cloudflare-read/(.*)$': '<rootDir>/src/generated/cloudflare-read/$1',
    // Its query compiler: Worker-style wasm module import and ESM glue.
    '^\\./query_compiler_fast_bg\\.wasm\\?module$': '<rootDir>/src/__tests__/helpers/prisma-d1-query-compiler-wasm.js',
    '^\\./query_compiler_fast_bg\\.js$': '<rootDir>/node_modules/@prisma/client/runtime/query_compiler_fast_bg.sqlite.js',
    // ESM-only; @prisma/adapter-d1 loads it for an HTTP mode the app never uses.
    '^ky$': '<rootDir>/src/__tests__/helpers/ky.js',
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  setupFiles: ['<rootDir>/jest.setup.js'],
  setupFilesAfterEnv: ['<rootDir>/jest.browser-setup.js'],
  collectCoverageFrom: [
    'src/lib/auth.ts',
    'src/lib/gamification.ts',
    'src/lib/validations.ts',
  ],
};
