export function refreshTotals() {
  return { folders: 0, added: 0, reused: 0, unchanged: 0, issues: 0, partial: false };
}
export type RefreshTotals = ReturnType<typeof refreshTotals>;
export type RefreshRow = RefreshTotals & { name: string; reasons: Set<string> };
type Result = RefreshTotals & { rows: RefreshRow[]; at: number; targeted: boolean };
let latest: Result | null = null;
const listeners = new Set<() => void>();
export function subscribeRefresh(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const lastRefreshResult = () => latest;
export function finishRefresh(totals: RefreshTotals, targeted: boolean, rows: RefreshRow[]) {
  for (const row of rows) {
    for (const key of ["added", "folders", "unchanged", "reused", "issues"] as const)
      totals[key] += row[key];
    totals.partial ||= row.partial;
  }
  if (!totals.folders && !totals.issues) return;
  latest = { rows, ...totals, at: Date.now(), targeted };
  for (const fn of listeners) fn();
}
