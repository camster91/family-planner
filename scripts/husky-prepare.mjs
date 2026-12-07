// npm `prepare` hook for husky 9.
//
// husky 9 installs by running `git config core.hooksPath .husky/_`. That
// setting lives in the repository's shared .git/config, so running it from a
// linked worktree (where .git is a file, not a folder) rewrites the hooks path
// for the main checkout and every other worktree too. Skip the install there,
// in CI and in coding-agent shells; only a developer's main checkout installs
// hooks. HUSKY=0 also skips, as husky itself documents.
import { statSync } from 'node:fs'

function skipReason() {
  if (process.env.HUSKY === '0') return 'HUSKY=0'
  if (process.env.CI) return 'CI'
  if (process.env.CLAUDECODE) return 'coding-agent shell'
  let git
  try {
    git = statSync('.git')
  } catch {
    return 'no .git'
  }
  if (!git.isDirectory()) return 'linked git worktree'
  return null
}

const reason = skipReason()
if (reason) {
  console.log(`husky - skipped (${reason})`)
} else {
  let husky
  try {
    ;({ default: husky } = await import('husky'))
  } catch {
    // Production installs (--omit=dev) do not have husky.
    console.log('husky - skipped (not installed)')
  }
  const message = husky ? husky() : ''
  if (message) console.log(`husky - ${message}`)
}
