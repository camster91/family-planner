import { storageBackend } from '@/lib/storage-backend'

// A production deployment that lost HEREWOVEN_STORAGE must fail loudly, not
// quietly read and write PostgreSQL instead of D1. Development, tests and
// `next build` keep the PostgreSQL default.
describe('storageBackend', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
  })

  function withEnv(env: Record<string, string | undefined>) {
    process.env = { ...saved }
    delete process.env.HEREWOVEN_STORAGE
    delete process.env.NEXT_PHASE
    delete process.env.npm_lifecycle_event
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }

  it.each(['postgres', 'd1'] as const)('returns an explicit %s in any environment', (backend) => {
    withEnv({ NODE_ENV: 'production', HEREWOVEN_STORAGE: backend })
    expect(storageBackend()).toBe(backend)
  })

  it('throws in a production server when the variable is unset', () => {
    withEnv({ NODE_ENV: 'production' })
    expect(() => storageBackend()).toThrow('HEREWOVEN_STORAGE is not set')
  })

  it('keeps the PostgreSQL default for development, tests and next build', () => {
    withEnv({ NODE_ENV: 'development' })
    expect(storageBackend()).toBe('postgres')
    withEnv({ NODE_ENV: 'test' })
    expect(storageBackend()).toBe('postgres')
    withEnv({ NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' })
    expect(storageBackend()).toBe('postgres')
    withEnv({ NODE_ENV: 'production', npm_lifecycle_event: 'build' })
    expect(storageBackend()).toBe('postgres')
  })

  it('never falls back on an invalid value', () => {
    withEnv({ NODE_ENV: 'development', HEREWOVEN_STORAGE: 'typo' })
    expect(() => storageBackend()).toThrow('HEREWOVEN_STORAGE must be postgres or d1')
    withEnv({ NODE_ENV: 'development', HEREWOVEN_STORAGE: '' })
    expect(() => storageBackend()).toThrow('HEREWOVEN_STORAGE must be postgres or d1')
  })
})
