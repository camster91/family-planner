const path = require('node:path')

// Baseline security headers applied to every route, including paths that
// src/middleware.ts does not reach (its matcher skips /_next/static,
// /_next/image and favicon.ico) and responses the middleware returns early
// (CSRF rejections and redirects).
//
// Values deliberately mirror the headers src/middleware.ts sets so the two
// layers never disagree. If you change one, change the other.
//
// - Middleware owns Permissions-Policy at runtime, including early replies.
//   App capture pages can request same-origin microphone/camera for explicit voice and photo actions.
//   Static paths excluded by its matcher retain the deny-all fallback below;
//   a competing global header would block calls when Next combines headers.
// - X-Frame-Options DENY: no route is intended to be framed. The Capacitor
//   Android shell loads the site as a top-level document, not in a frame.
// - HSTS is production-only so local http://localhost development keeps working.
//
// - Content-Security-Policy is sent in REPORT-ONLY mode: browsers log
//   violations to the console but block nothing. Watch for violations on the
//   tablet and phone flows, then switch the key to Content-Security-Policy.
//   'unsafe-inline' for scripts stays until Next.js inline scripts use nonces.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
]

function originOf(url) {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

// PostHog loads from and reports to its API host (and its asset CDN).
const analyticsOrigins = [
  originOf(process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://app.posthog.com'),
  'https://*.posthog.com',
].filter(Boolean)

const isDev = process.env.NODE_ENV !== 'production'

// `npm run dev:d1` (scripts/cloudflare/local-dev.mjs) only: bind the local
// Wrangler D1/R2/password-compute state so getCloudflareContext() works under
// `next dev`. The generated config is local-only (no account id, fabricated
// database id). Every other dev, test and build path is unchanged.
if (isDev && process.env.HEREWOVEN_LOCAL_D1_CONFIG) {
  import('@opennextjs/cloudflare').then(({ initOpenNextCloudflareForDev }) =>
    initOpenNextCloudflareForDev({
      configPath: process.env.HEREWOVEN_LOCAL_D1_CONFIG,
      persist: { path: process.env.HEREWOVEN_LOCAL_D1_PERSIST },
    })
  )
}

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} ${analyticsOrigins.join(' ')}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  // The offline-page service worker (O-41, public/sw.js) is same-origin.
  "worker-src 'self'",
  `connect-src 'self' ${analyticsOrigins.join(' ')}${isDev ? ' ws:' : ''}`,
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

securityHeaders.push({ key: 'Content-Security-Policy-Report-Only', value: contentSecurityPolicy })

if (process.env.NODE_ENV === 'production') {
  securityHeaders.push({
    key: 'Strict-Transport-Security',
    value: 'max-age=31536000; includeSubDomains; preload',
  })
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Stop `next dev` from writing its managed agent-rules block into AGENTS.md
  // and CLAUDE.md; AGENTS.md is the repository's own operating contract.
  agentRules: false,
  output: 'standalone',
  // undici (src/lib/safe-fetch.ts, DNS-pinned fetch for user-supplied URLs) is
  // Node-only; load it from node_modules at runtime instead of bundling it.
  // Standalone output traces it into the server build.
  serverExternalPackages: ['undici'],
  // Build identity (#161, src/lib/build-info.ts): when this bundle was
  // compiled, served by GET /api/version. Inlined at build time, so it is not
  // a runtime variable and a deploy cannot inherit an older value.
  env: {
    FP_BUILT_AT: new Date().toISOString(),
  },
  images: {
    remotePatterns: [],
  },
  webpack(config, { dev, isServer }) {
    if (isServer) {
      // Keep this precompiled Workers module for Wrangler/OpenNext to bundle.
      // Webpack must not parse or dynamically compile the Prisma Wasm binary.
      // Native .wasm imports let Wrangler resolve the static file correctly;
      // keeping ?module on an absolute import breaks its module collector.
      config.externals.push(({ context, request }, callback) => {
        if (context?.endsWith(path.join('generated', 'cloudflare-read', 'internal')) && request?.endsWith('.wasm?module')) {
          return callback(null, `import ${path.resolve(context, request.replace(/\?module$/, ''))}`)
        }
        callback()
      })
    }

    // Production runs are cold, reproducible builds. Do not retain Webpack's
    // large filesystem cache alongside the standalone release artifact.
    if (!dev) config.cache = false
    if (dev || isServer || !config.optimization?.splitChunks) return config
    const splitChunks = config.optimization.splitChunks
    // Consolidate code already required by the root/dashboard layout. A fixed
    // name is safe only for that existing layout membership: async-only
    // features and modules used by another initial route stay with Next's
    // ordinary splitting. Styles keep their existing chunking and order.
    const initialSharedSource = /(?:[\\/]src[\\/]|[\\/]node_modules[\\/]lucide-react[\\/]dist[\\/]esm[\\/])/
    // Next's small navigation shim and dynamic helpers are already eager in
    // root/dashboard layouts but can be copied into hydration chunks. Admit
    // only these files with the same proved initial-owner boundary below.
    const initialFrameworkHelper = /[\\/]node_modules[\\/]next[\\/]dist[\\/](?:shared[\\/]lib[\\/](?:lazy-dynamic[\\/](?:dynamic-bailout-to-csr|preload-chunks|react-browser-bailout|loadable)\.js$|app-dynamic\.js$)|api[\\/](?:app-dynamic|navigation)\.js$|server[\\/]app-render[\\/](?:work-async-storage\.external|work-async-storage-instance|async-local-storage)\.js$)/
    const eligible = (module) => {
      const resource = module.nameForCondition?.()
      return Boolean(resource && !/\.(?:css|scss|sass|less|styl)(?:$|\?)/i.test(resource) && (initialSharedSource.test(resource) || initialFrameworkHelper.test(resource)))
    }
    // Shared initial chunks can be unnamed. Their initial entrypoint groups,
    // rather than a nullable chunk name, establish who already needs a module.
    const initialOwners = (module, chunkGraph) => {
      const chunks = Array.from(chunkGraph.getModuleChunksIterable(module)).filter(chunk => chunk.canBeInitial())
      const owners = chunks.flatMap(chunk => Array.from(chunk.groupsIterable).filter(group => group.isInitial()).map(group => group.name))
      if (!chunks.length || chunks.some(chunk => !Array.from(chunk.groupsIterable).some(group => group.isInitial())) || owners.some(owner => typeof owner !== 'string' || !owner)) return null
      return owners
    }
    // The design gallery (/dev/design-system) is a development page that
    // renders fixture props for most components; production answers 404 for
    // it unless explicitly enabled. Its imports must not stop real routes from
    // sharing shell code, or that code is copied into each route's own
    // chunks instead (Today then downloaded the layout's error boundary,
    // dialog and date helpers twice). The gallery simply loads the shared
    // shell chunks too.
    const sharesShell = (owner) => owner.startsWith('app/dashboard/') || owner.startsWith('app/dev/')
    const inLayout = (module, chunkGraph, layout) => {
      if (!eligible(module)) return false
      const owners = initialOwners(module, chunkGraph)
      if (!owners?.includes(layout)) return false
      return layout === 'app/layout' || owners.every(sharesShell)
    }
    const inBoardShell = (module, chunkGraph) => {
      if (!eligible(module)) return false
      const owners = initialOwners(module, chunkGraph)
      // Both surfaces must already require every module in this shared chunk.
      return Boolean(owners?.includes('app/dashboard/layout') && owners.includes('app/device/today/page') && owners.every(owner => sharesShell(owner) || owner === 'app/device/today/page'))
    }
    const sharedLayoutGroup = (layout, name, priority) => ({
      test: (module, { chunkGraph }) => inLayout(module, chunkGraph, layout),
      // Once layout membership is proved above, reuse that same module in
      // hydration-loaded chunks too, rather than shipping a second copy.
      chunks: 'all',
      minChunks: 1,
      minSize: 0,
      name,
      reuseExistingChunk: true,
      enforce: true,
      priority,
    })
    config.optimization.splitChunks = {
      ...splitChunks,
      cacheGroups: {
        ...splitChunks.cacheGroups,
        herewovenRootLayout: sharedLayoutGroup('app/layout', 'root-layout-shared', 20),
        herewovenBoardShell: { ...sharedLayoutGroup('app/dashboard/layout', 'board-shell-shared', 15), test: (module, { chunkGraph }) => inBoardShell(module, chunkGraph) },
        herewovenDashboardLayout: sharedLayoutGroup('app/dashboard/layout', 'dashboard-layout-shared', 10),
      },
    }
    return config
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      ...['/_next/static/:path*', '/_next/image', '/favicon.ico', '/public/:path*'].map(source => ({
        source,
        headers: [{ key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }],
      })),
      // O-41: browsers re-check the worker script on navigation; make sure no
      // proxy or CDN serves an old copy in between.
      {
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache' }],
      },
    ]
  },
  // The offline page is a static file (public/offline.html) so the service
  // worker can show it with no server; /offline is its friendly address.
  async rewrites() {
    return [{ source: '/offline', destination: '/offline.html' }]
  },
}

module.exports = nextConfig
