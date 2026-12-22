export function refreshTotals() {
  return { folders: 0, added: 0, reused: 0, unchanged: 0, issues: 0, partial: false };
}
export type RefreshTotals = ReturnType<typeof refreshTotals>;
type Result = RefreshTotals & { at: number; targeted: boolean };
let latest: Result | null = null;
const listeners = new Set<() => void>();
export function subscribeRefresh(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const lastRefreshResult = () => latest;
export function finishRefresh(totals: RefreshTotals, targeted: boolean) {
  latest = { ...totals, at: Date.now(), targeted };
  for (const fn of listeners) fn();
}
