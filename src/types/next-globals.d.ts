// Committed stand-in for the gitignored next-env.d.ts. The split typecheck
// configs (tsconfig.app/tests-*/e2e.json) each see only part of the tree, so
// a chunk that never imports `next` would otherwise lose Next's ambient
// declarations such as `*.module.css` and `*.png` imports.
/// <reference types="next" />
/// <reference types="next/image-types/global" />
