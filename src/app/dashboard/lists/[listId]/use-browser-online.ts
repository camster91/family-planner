"use client";

import * as React from "react";

function subscribeToConnection(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}
const browserOnline = () => navigator.onLine !== false;
const assumeOnline = () => true;

/**
 * The browser's connection (navigator.onLine and its online/offline events).
 * Online on the server and during hydration, so both renders match.
 */
export function useBrowserOnline(): boolean {
  return React.useSyncExternalStore(
    subscribeToConnection,
    browserOnline,
    assumeOnline,
  );
}
