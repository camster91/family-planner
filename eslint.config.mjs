import nextCoreWebVitals from 'eslint-config-next/core-web-vitals'

// Route folders such as [listId] are literal path segments, not glob classes.
const globLiteral = (path) => path.replace(/[[\]]/g, '\\$&')

// React Compiler lint backlog: files not yet reviewed for these rules.
// react-hooks/set-state-in-effect: 10 findings left in 7 files (count per file).
const SET_STATE_IN_EFFECT_TODO = [
  'src/app/dashboard/inventory/InventoryClient.tsx', // 1
  'src/app/dashboard/settings/CalendarFeedReview.tsx', // 1
  'src/app/dashboard/settings/CalendarSubscriptionsSection.tsx', // 1
  'src/app/dashboard/settings/CalendarSyncSection.tsx', // 1
  'src/app/dashboard/settings/SettingsClient.tsx', // 3
  'src/components/assistant/AssistantHost.tsx', // 2
  'src/components/budget/BudgetDashboard.tsx', // 1
]

// react-hooks/refs: 28 findings left in 1 files (count per file).
const REFS_TODO = [
  'src/components/meals/RecipeDraftBoundary.tsx', // 28
]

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
  {
    files: SET_STATE_IN_EFFECT_TODO.map(globLiteral),
    rules: { 'react-hooks/set-state-in-effect': 'off' },
  },
  {
    files: REFS_TODO.map(globLiteral),
    rules: { 'react-hooks/refs': 'off' },
  },
]

export default config
