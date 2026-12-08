import nextCoreWebVitals from 'eslint-config-next/core-web-vitals'

// Route folders such as [listId] are literal path segments, not glob classes.
const globLiteral = (path) => path.replace(/[[\]]/g, '\\$&')

// React Compiler lint backlog: files not yet reviewed for these rules.
// react-hooks/set-state-in-effect: 156 findings left in 112 files (count per file).
const SET_STATE_IN_EFFECT_TODO = [
  'src/app/dashboard/allowance/create/AllowanceCreateForm.tsx', // 1
  'src/app/dashboard/allowance/page.tsx', // 2
  'src/app/dashboard/analytics/page.tsx', // 1
  'src/app/dashboard/anniversaries/page.tsx', // 1
  'src/app/dashboard/budget/imported/ArchiveReview.tsx', // 2
  'src/app/dashboard/calendar/CalendarPlanner.tsx', // 3
  'src/app/dashboard/calendar/create/CreateEventForm.tsx', // 1
  'src/app/dashboard/calendar/edit/EditEventForm.tsx', // 1
  'src/app/dashboard/chores/chores-content/use-chores-board.ts', // 3
  'src/app/dashboard/chores/create/CreateChoreForm.tsx', // 4
  'src/app/dashboard/emergency/page.tsx', // 2
  'src/app/dashboard/family/invite/page.tsx', // 1
  'src/app/dashboard/family/page.tsx', // 1
  'src/app/dashboard/family/settings/page.tsx', // 1
  'src/app/dashboard/handoff/page.tsx', // 3
  'src/app/dashboard/help/SyncDiagnostics.tsx', // 1
  'src/app/dashboard/inventory/InventoryClient.tsx', // 2
  'src/app/dashboard/inventory/ScanFridgeDialog.tsx', // 2
  'src/app/dashboard/lists/ListsClient.tsx', // 1
  'src/app/dashboard/lists/PendingTickRecovery.tsx', // 1
  'src/app/dashboard/lists/[listId]/ListDetailClient.tsx', // 1
  'src/app/dashboard/lists/[listId]/ListItemTaskControl.tsx', // 1
  'src/app/dashboard/lists/[listId]/PersonGroceryAdd.tsx', // 1
  'src/app/dashboard/lists/[listId]/use-list-item-sync.ts', // 1
  'src/app/dashboard/lists/create/CreateListForm.tsx', // 1
  'src/app/dashboard/locations/page.tsx', // 1
  'src/app/dashboard/meals/explore/ExploreClient.tsx', // 1
  'src/app/dashboard/messages/page.tsx', // 1
  'src/app/dashboard/notes/page.tsx', // 2
  'src/app/dashboard/notifications/page.tsx', // 1
  'src/app/dashboard/pickups/page.tsx', // 1
  'src/app/dashboard/projects/[id]/ProjectDetailActions.tsx', // 1
  'src/app/dashboard/projects/[id]/SendToCalendarButton.tsx', // 1
  'src/app/dashboard/rewards/RewardsBoard.tsx', // 3
  'src/app/dashboard/rewards/create/CreateRewardForm.tsx', // 1
  'src/app/dashboard/search/SearchClient.tsx', // 1
  'src/app/dashboard/settings/CalendarFeedReview.tsx', // 1
  'src/app/dashboard/settings/CalendarSubscriptionsSection.tsx', // 1
  'src/app/dashboard/settings/CalendarSyncSection.tsx', // 1
  'src/app/dashboard/settings/SettingsClient.tsx', // 3
  'src/app/dashboard/settings/activity/ActivityClient.tsx', // 1
  'src/app/dashboard/settings/imports/ImportsClient.tsx', // 1
  'src/app/dashboard/sick-days/page.tsx', // 1
  'src/app/dashboard/travel/page.tsx', // 2
  'src/app/handoff/[token]/HandoffClient.tsx', // 1
  'src/app/join/page.tsx', // 1
  'src/components/account/DeleteAccountDialog.tsx', // 1
  'src/components/account/LazyDeleteAccountDialog.tsx', // 1
  'src/components/account/LazyNotificationPreferences.tsx', // 1
  'src/components/account/NotificationPreferences.tsx', // 1
  'src/components/assistant/AiUsagePanel.tsx', // 1
  'src/components/assistant/AssistantHost.tsx', // 2
  'src/components/assistant/LocalVoiceDraft.tsx', // 1
  'src/components/assistant/assistant-panel/use-assistant-panel-controller.ts', // 1
  'src/components/assistant/use-voice-draft.ts', // 1
  'src/components/budget/BudgetDashboard.tsx', // 1
  'src/components/budget/TransactionForm.tsx', // 1
  'src/components/calendar/preparation/PreparationPicker.tsx', // 1
  'src/components/calendar/preparation/PreparationSheet.tsx', // 5
  'src/components/calendar/review/ScheduleReviewSheet.tsx', // 1
  'src/components/capture/CaptureDraftFields.tsx', // 2
  'src/components/capture/capture-box/use-capture-box-controller.ts', // 2
  'src/components/chores/RoutineStackEditor.tsx', // 2
  'src/components/chores/useChorePreparationContext.ts', // 1
  'src/components/dashboard/HomeSummary.tsx', // 2
  'src/components/dashboard/TodaySetup.tsx', // 1
  'src/components/dashboard/WeeklyResetLauncher.tsx', // 1
  'src/components/dashboard/WeeklyResetReview.tsx', // 1
  'src/components/device/DeviceGroceryAdd.tsx', // 1
  'src/components/device/DeviceHouseholdHelper.tsx', // 1
  'src/components/device/DeviceTodayScreen.tsx', // 4
  'src/components/device/DevicesManager.tsx', // 3
  'src/components/device/ElevationSheet.tsx', // 1
  'src/components/device/PairScreen.tsx', // 1
  'src/components/device/PairTabletDialog.tsx', // 2
  'src/components/family/ProfileAccountLinkManager.tsx', // 1
  'src/components/fridge/BoardSettings.tsx', // 2
  'src/components/fridge/PersonQueueStorageRecovery.tsx', // 1
  'src/components/fridge/TodayBoard.tsx', // 2
  'src/components/fridge/board-actions.ts', // 2
  'src/components/fridge/sync-status.tsx', // 1
  'src/components/fridge/use-board-sync.ts', // 1
  'src/components/inventory/InventoryCookingSheet.tsx', // 1
  'src/components/inventory/InventoryRecovery.tsx', // 1
  'src/components/inventory/InventoryRestockSheet.tsx', // 1
  'src/components/layout/CommandPalette.tsx', // 1
  'src/components/layout/CommandPaletteHost.tsx', // 1
  'src/components/meals/BulkCookingPanel.tsx', // 3
  'src/components/meals/PreparedRecipe.tsx', // 1
  'src/components/meals/RecipeCollections.tsx', // 1
  'src/components/meals/RecipeCookingView.tsx', // 1
  'src/components/meals/RecipeCuration.tsx', // 2
  'src/components/meals/RecipePicker.tsx', // 1
  'src/components/meals/RecipeReuseLauncher.tsx', // 1
  'src/components/meals/planning/FoodAiProposal.tsx', // 1
  'src/components/meals/planning/FoodGroceryOutcomes.tsx', // 1
  'src/components/meals/planning/FoodRecordPicker.tsx', // 1
  'src/components/meals/use-meal-creation.ts', // 1
  'src/components/meals/use-meal-week.ts', // 2
  'src/components/onboarding/FirstChoresStep.tsx', // 1
  'src/components/onboarding/OnboardingFlow.tsx', // 1
  'src/components/providers/display-preferences-provider.tsx', // 1
  'src/components/review/ChangeTimeline.tsx', // 1
  'src/components/review/SavedRequestsReview.tsx', // 1
  'src/components/ui/legacy-queue-recovery.tsx', // 1
  'src/components/ui/offline-banner.tsx', // 1
  'src/components/ui/queue-storage-recovery.tsx', // 1
  'src/components/ui/recovered-queue-changes.tsx', // 2
  'src/components/ui/toast.tsx', // 1
  'src/components/ui/use-online.ts', // 1
  'src/i18n/core.tsx', // 2
  'src/lib/person-filter-preference.ts', // 1
]

// react-hooks/refs: 441 findings left in 71 files (count per file).
const REFS_TODO = [
  'src/app/dashboard/calendar/edit/EditEventForm.tsx', // 12
  'src/app/dashboard/chores/chores-content/use-chores-board.ts', // 8
  'src/app/dashboard/chores/create/CreateChoreForm.tsx', // 10
  'src/app/dashboard/chores/edit/EditChoreForm.tsx', // 1
  'src/app/dashboard/family/settings/page.tsx', // 1
  'src/app/dashboard/inventory/InventoryClient.tsx', // 48
  'src/app/dashboard/inventory/ScanFridgeDialog.tsx', // 4
  'src/app/dashboard/lists/PendingTickRecovery.tsx', // 1
  'src/app/dashboard/lists/[listId]/ListDetailClient.tsx', // 1
  'src/app/dashboard/lists/[listId]/use-list-item-sync.ts', // 1
  'src/app/dashboard/lists/[listId]/use-list-version-sync.ts', // 1
  'src/app/dashboard/lists/create/CreateListForm.tsx', // 2
  'src/app/dashboard/locations/page.tsx', // 1
  'src/app/dashboard/meals/explore/ExploreClient.tsx', // 10
  'src/app/dashboard/meals/recipes/[id]/page.tsx', // 3
  'src/app/dashboard/notes/page.tsx', // 1
  'src/app/dashboard/pickups/page.tsx', // 3
  'src/app/dashboard/projects/[id]/ProjectDetailActions.tsx', // 1
  'src/app/dashboard/rewards/RewardsBoard.tsx', // 1
  'src/app/dashboard/settings/activity/ActivityClient.tsx', // 1
  'src/app/dashboard/settings/imports/ImportsClient.tsx', // 24
  'src/components/assistant/AiUsagePanel.tsx', // 9
  'src/components/assistant/assistant-panel/AssistantChatTab.tsx', // 3
  'src/components/assistant/assistant-panel/AssistantReportTab.tsx', // 4
  'src/components/calendar/CalendarReadScope.tsx', // 9
  'src/components/calendar/preparation/PreparationSheet.tsx', // 10
  'src/components/calendar/preparation/usePreparationSession.ts', // 2
  'src/components/calendar/review/useScheduleReviewSession.ts', // 2
  'src/components/capture/CaptureDraftBoundary.tsx', // 75
  'src/components/capture/CaptureDraftFields.tsx', // 1
  'src/components/capture/CaptureSheet.tsx', // 1
  'src/components/capture/ReviewedDescriptionDraft.tsx', // 1
  'src/components/capture/capture-box/use-capture-box-controller.ts', // 3
  'src/components/chores/IndependentRoutineManager.tsx', // 18
  'src/components/chores/OwnedChoreReview.tsx', // 1
  'src/components/chores/RoutineScheduleEditor.tsx', // 1
  'src/components/chores/RoutineScheduleManager.tsx', // 18
  'src/components/chores/RoutineStackEditor.tsx', // 2
  'src/components/chores/useChorePreparationContext.ts', // 13
  'src/components/chores/useRoutineLinkNavigation.ts', // 1
  'src/components/dashboard/WeeklyResetReview.tsx', // 2
  'src/components/device/PairTabletDialog.tsx', // 3
  'src/components/device/use-device-board-actions.tsx', // 7
  'src/components/fridge/board-actions.ts', // 4
  'src/components/fridge/use-board-sync.ts', // 4
  'src/components/inventory/InventoryCookingSheet.tsx', // 2
  'src/components/inventory/InventoryRecovery.tsx', // 6
  'src/components/inventory/InventoryRestockSheet.tsx', // 6
  'src/components/inventory/use-food-barcode-camera.ts', // 1
  'src/components/layout/pending-form-navigation.tsx', // 3
  'src/components/meals/AddToGroceriesButton.tsx', // 1
  'src/components/meals/BulkCookingPanel.tsx', // 5
  'src/components/meals/MealPrepActionSheet.tsx', // 6
  'src/components/meals/MealPrepEditor.tsx', // 1
  'src/components/meals/OnlineRecipePicker.tsx', // 10
  'src/components/meals/RecipeCollections.tsx', // 5
  'src/components/meals/RecipeDraftBoundary.tsx', // 28
  'src/components/meals/RecipeReuseLauncher.tsx', // 1
  'src/components/meals/planning/FoodPlanningSheet.tsx', // 1
  'src/components/meals/planning/FoodRecordPicker.tsx', // 1
  'src/components/meals/recovery/BulkRecoveryContext.tsx', // 2
  'src/components/meals/recovery/BulkRecoveryShelf.tsx', // 1
  'src/components/meals/recovery/useBulkRecovery.ts', // 2
  'src/components/meals/use-meal-prep-mutation.ts', // 1
  'src/components/meals/use-meal-week.ts', // 2
  'src/components/responsibility/ResponsibilitySheet.tsx', // 20
  'src/components/review/ChangeTimeline.tsx', // 1
  'src/components/review/SavedRequestsReview.tsx', // 1
  'src/components/ui/legacy-queue-recovery.tsx', // 1
  'src/components/ui/recovered-queue-changes.tsx', // 3
  'src/components/ui/swipe-row.tsx', // 1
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
