'use client'

import * as React from 'react'
import { watchNativeApp } from '@/lib/native-app-lazy'

// One shared reading for every mounted reader. `latest` is the last signal
// (browser event or native callback), or null while nobody is listening, when
// `navigator.onLine` is read directly.
let latest: boolean | null = null
let stopWatching: (() => void) | null = null
const listeners = new Set<() => void>()

function report(online: boolean) {
  if (latest === online) return
  latest = online
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    latest = navigator.onLine !== false
    const up = () => report(true)
    const down = () => report(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    const stopNative = watchNativeApp(native => native.watchNativeConnection(report))
    stopWatching = () => {
      stopNative()
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    stopWatching?.()
    stopWatching = null
    latest = null
  }
}

const getSnapshot = () => latest ?? navigator.onLine !== false
const getServerSnapshot = () => true

/**
 * `navigator.onLine`, kept current by the `online` / `offline` events. Starts
 * true on the server and the first client render, so markup matches. Shared
 * by the Today board (#119) and the inventory page (#121).
 */
export function useOnline(): boolean {
  return React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
