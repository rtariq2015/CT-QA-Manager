import { useSyncExternalStore } from "react";

/**
 * True from start-up until saved reports have been checked again and every scanner folder has
 * been read once. Until then the counts on the pages can still change.
 */
let checking = true;
const subs = new Set<() => void>();

export function finishStartupCheck() {
  if (!checking) return;
  checking = false;
  for (const f of subs) f();
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
const current = () => checking;

export function useStartupChecking() {
  return useSyncExternalStore(subscribe, current, current);
}

/** Tests only. */
export function _resetStartupCheck() {
  checking = true;
}
