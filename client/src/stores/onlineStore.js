// client/src/stores/onlineStore.js
// Single source of truth for "are we online". navigator.onLine is only a
// hint — it reports true on captive portals (hotel/airport wifi), where the
// interface is up but nothing is reachable. Actual API request outcomes are
// authoritative: any response from the backend (even a 4xx/5xx) proves
// reachability, and a no-response network failure proves the opposite. The
// axios interceptors in services/api.js feed those outcomes in.
//
// Components subscribe with `useOnlineStore((s) => s.isOnline)`;
// non-component code (async fetchers, stores) calls the `isOnline()` getter.

import { create } from 'zustand';

const useOnlineStore = create((set) => ({
  isOnline: navigator.onLine,
  setOnline: (isOnline) => set({ isOnline }),
}));

// Browser events remain useful hints: 'offline' is trustworthy (the
// interface went down), 'online' is optimistic (the next failed request
// flips it back).
window.addEventListener('online', () => useOnlineStore.getState().setOnline(true));
window.addEventListener('offline', () => useOnlineStore.getState().setOnline(false));

export const isOnline = () => useOnlineStore.getState().isOnline;

// ---------------------------------------------------------------------------
// Getting back online.
//
// A single failed request marks the app offline, and the offline views then
// stop making requests — so nothing was left to notice that the connection
// had returned (the browser's 'online' event only fires when the network
// interface itself went down and up). While offline because of a failure,
// probe the backend with a growing delay, and again whenever the app comes
// back to the foreground.
// ---------------------------------------------------------------------------
const PROBE_MIN_MS = 4000;
const PROBE_MAX_MS = 30000;
let probe = null;        // () => Promise<boolean>, registered by services/api.js
let probeTimer = null;
let probeDelay = PROBE_MIN_MS;
let probing = false;

/** services/api.js registers how to ask "is the backend there?". */
export const setReachabilityProbe = (fn) => { probe = fn; };

const stopProbing = () => {
  clearTimeout(probeTimer);
  probeTimer = null;
  probeDelay = PROBE_MIN_MS;
};

const scheduleProbe = () => {
  if (probeTimer || !probe) return;
  probeTimer = setTimeout(async () => {
    probeTimer = null;
    await checkConnection();
    if (!isOnline()) {
      probeDelay = Math.min(probeDelay * 2, PROBE_MAX_MS);
      scheduleProbe();
    }
  }, probeDelay);
};

/**
 * Ask the backend right now. Resolves with the resulting online state.
 * Safe to call from a "Try again" button.
 */
export const checkConnection = async () => {
  if (!probe || probing) return isOnline();
  probing = true;
  try {
    if (await probe()) noteBackendReachable();
  } catch {
    // still unreachable
  } finally {
    probing = false;
  }
  return isOnline();
};

/** A request reached the backend (any HTTP response counts). */
export const noteBackendReachable = () => {
  stopProbing();
  useOnlineStore.getState().setOnline(true);
};

/** A request died without any response (network error / timeout). */
export const noteNetworkFailure = () => {
  useOnlineStore.getState().setOnline(false);
  // With the interface down the browser's 'online' event will tell us;
  // otherwise it is on us to find out when the backend is back
  if (navigator.onLine) scheduleProbe();
};

// Back in the foreground (phone unlocked, tab re-selected): check at once
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !isOnline() && navigator.onLine) {
    checkConnection();
  }
});

export default useOnlineStore;
