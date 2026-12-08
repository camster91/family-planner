'use client'

import * as React from 'react'
import { BOARD_POLL_MS, BoardVersionPoller } from '@/lib/board-sync'

// The last online/offline event, shared by every reader; null while nobody
// listens, when navigator.onLine is read directly.
let lastEvent: boolean | null = null
const onlineListeners = new Set<() => void>()

function onConnection(event: Event) {
  const online = event.type === 'online'
  if (lastEvent === online) return
  lastEvent = online
  for (const listener of [...onlineListeners]) listener()
}

function subscribeOnline(listener: () => void): () => void {
  onlineListeners.add(listener)
  if (onlineListeners.size === 1) {
    lastEvent = navigator.onLine
    window.addEventListener('online', onConnection)
    window.addEventListener('offline', onConnection)
  }
  return () => {
    onlineListeners.delete(listener)
    if (onlineListeners.size > 0) return
    window.removeEventListener('online', onConnection)
    window.removeEventListener('offline', onConnection)
    lastEvent = null
  }
}

/**
 * navigator.onLine, kept current by the online/offline events. True on the
 * server and while hydrating, so markup matches.
 */
export function useOnline(): boolean {
  return React.useSyncExternalStore(
    subscribeOnline,
    () => lastEvent ?? navigator.onLine,
    () => true,
  )
}

/** The hook's poller, created on first use; it reads the latest callbacks. */
function ensurePoller(
  pollerRef: React.RefObject<BoardVersionPoller | null>,
  checkRef: React.RefObject<() => Promise<string>>,
  refreshRef: React.RefObject<() => void>,
  onChange: (state: { lastSyncAt: number | null; failing: boolean }) => void,
): BoardVersionPoller {
  if (pollerRef.current) return pollerRef.current
  const created: BoardVersionPoller = new BoardVersionPoller({
    fetchVersion: () => checkRef.current(),
    refresh: () => refreshRef.current(),
    now: Date.now,
    isVisible: () => document.visibilityState === 'visible',
    isOnline: () => navigator.onLine,
    onChange: () =>
      onChange({ lastSyncAt: created.lastSyncAt ?? null, failing: (created.failures ?? 0) > 0 }),
  })
  pollerRef.current = created
  return created
}

export interface BoardSync {
  /** When the data on screen was last confirmed current (viewer's clock, ms). */
  lastSyncAt: number | null
  online: boolean
  /**
   * The last check failed (network, 429, 5xx). The "can't reach" notice needs
   * this as well as old data, so returning to a tab that was hidden (no checks
   * while hidden) does not flash it before the first check answers.
   */
  failing: boolean
  /** Polite screen-reader message; changes only when new data arrives. */
  announcement: string
}

/**
 * Keeps the board current (#271): checks the version about every
 * BOARD_POLL_MS while visible and online, at once when the tab becomes
 * visible or the connection returns, and re-fetches only on a change (plus
 * the slow full refresh in src/lib/board-sync.ts). Paused while hidden.
 */
export function useBoardSync({
  version,
  generatedAt,
  checkVersion,
  refresh,
  enabled = true,
  announcementMessage = 'The board has been updated.',
}: {
  version: string | undefined
  generatedAt: string
  checkVersion: () => Promise<string>
  refresh: () => void
  enabled?: boolean
  announcementMessage?: string
}): BoardSync {
  const online = useOnline()
  const [lastSyncAt, setLastSyncAt] = React.useState<number | null>(null)
  const [failing, setFailing] = React.useState(false)
  const [announcement, setAnnouncement] = React.useState('')
  // Latest callbacks without re-arming the timers on every render.
  const checkRef = React.useRef(checkVersion)
  const refreshRef = React.useRef(refresh)
  React.useLayoutEffect(() => {
    checkRef.current = checkVersion
    refreshRef.current = refresh
  })

  // One poller for the hook's life, made by the first effect that needs it.
  const pollerRef = React.useRef<BoardVersionPoller | null>(null)

  // New data (first render or a refresh): it is current as of now.
  const shownVersion = React.useRef<string | undefined | null>(null)
  React.useEffect(() => {
    const poller = ensurePoller(pollerRef, checkRef, refreshRef, (state) => {
      setLastSyncAt(state.lastSyncAt)
      setFailing(state.failing)
    })
    poller.loaded(version)
    // Announce real changes only, not the first load or a no-change refresh.
    if (shownVersion.current !== null && version !== shownVersion.current) {
      setAnnouncement(announcementMessage)
    }
    shownVersion.current = version
  }, [version, generatedAt, announcementMessage])

  React.useEffect(() => {
    if (!enabled) return
    const poller = ensurePoller(pollerRef, checkRef, refreshRef, (state) => {
      setLastSyncAt(state.lastSyncAt)
      setFailing(state.failing)
    })
    const tick = () => void poller.tick()
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    const timer = window.setInterval(tick, BOARD_POLL_MS)
    window.addEventListener('online', tick)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', tick)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled])

  return { lastSyncAt, online, failing, announcement }
}
