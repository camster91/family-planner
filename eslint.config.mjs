import nextCoreWebVitals from 'eslint-config-next/core-web-vitals'

const config = [
  {
    ignores: [
      '.next/**',
      // Generated Cloudflare bundles and local runtime state
      '.open-next/**',
      '.wrangler/**',
      'src/generated/cloudflare-read/**',
      'node_modules/**',
      'out/**',
      'coverage/**',
      // Playwright output (#155)
      'playwright-report/**',
      'test-results/**',
      'blob-report/**',
      // Generated Android/Capacitor output (Gradle build, cap sync copies)
      'android/**/build/**',
      'android/app/src/main/assets/public/**',
    ],
  },
  ...nextCoreWebVitals,
  {
    // eslint-config-next 16 enables eslint-plugin-react-hooks 7, whose
    // recommended set adds the React Compiler rules below as errors. On
    // first run they reported 645 errors (refs 449, set-state-in-effect 169,
    // purity 11, globals 10, immutability 4, static-components 2) in code
    // that already passed lint. Keep the previous rule set (rules-of-hooks
    // and exhaustive-deps) until those call sites are reviewed one area at
    // a time; turn each rule back on as its area is cleaned up.
    rules: {
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/globals': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/static-components': 'off',
      'react-hooks/use-memo': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/incompatible-library': 'off',
      'react-hooks/error-boundaries': 'off',
      'react-hooks/set-state-in-render': 'off',
      'react-hooks/unsupported-syntax': 'off',
      'react-hooks/config': 'off',
      'react-hooks/gating': 'off',
    },
  },
]

export default config
