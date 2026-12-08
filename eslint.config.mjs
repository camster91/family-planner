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
    // recommended set adds the React Compiler rules as errors. On first run
    // they reported 645 errors in code that already passed lint. Fixed and
    // back on everywhere: static-components, immutability, globals, purity.
    // set-state-in-effect and refs are on for all code except the files
    // listed below, which still have findings to review; remove a file from
    // its list once it is fixed. New files get both rules.
    rules: {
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
