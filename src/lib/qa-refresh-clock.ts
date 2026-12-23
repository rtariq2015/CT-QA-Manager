import type { Config } from "./qa-settings";

// Session only. A copied USB workspace must never inherit another computer's timer.
let snapshot: { interval: Config["sync"]; nextCheck: string | null } | null = null;
const listeners = new Set<() => void>();
export function subscribeSchedule(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const refreshSchedule = () => snapshot;
export function publishSchedule(interval?: Config["sync"]) {
  snapshot = interval
    ? {
        interval,
        nextCheck:
          interval === "launch"
            ? null
            : new Date(Date.now() + Number(interval) * 60000).toISOString(),
      }
    : null;
  for (const listener of listeners) listener();
}
