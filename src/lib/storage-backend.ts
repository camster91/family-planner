/**
 * Deployment-wide choice, never request/user input. No fallback on
 * misconfiguration.
 *
 * Local development and tests default to PostgreSQL. A production server must
 * choose explicitly: production is D1 (`wrangler.jsonc`), so a deployment that
 * lost the variable must fail loudly instead of quietly reading and writing a
 * different database. `next build` keeps the old default because it does not
 * serve household data.
 */
export function storageBackend(): 'postgres' | 'd1' {
  const backend = process.env.HEREWOVEN_STORAGE
  if (backend === undefined) {
    if (process.env.NODE_ENV === 'production' && !isBuildPhase()) {
      throw new Error('HEREWOVEN_STORAGE is not set: a production server must set it to postgres or d1')
    }
    return 'postgres'
  }
  if (backend === 'postgres' || backend === 'd1') return backend
  throw new Error('HEREWOVEN_STORAGE must be postgres or d1')
}

function isBuildPhase(): boolean {
  return process.env.NEXT_PHASE === 'phase-production-build' || process.env.npm_lifecycle_event === 'build'
}
