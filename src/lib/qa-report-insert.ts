import { newestFirst, type Report } from "./qa-data";

// Only arrays built here are known to be sorted. Re-sort once after a restore or a reread.
const sorted = new WeakSet<Report[]>();
export function insertReport(rows: Report[], report: Report) {
  const next = rows.filter((row) => row.id !== report.id);
  if (!sorted.has(rows)) next.sort(newestFirst);
  let lo = 0,
    hi = next.length;
  // Insert after equal timestamps, like the previous stable sort of [...rows, report].
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (newestFirst(next[mid]!, report) <= 0) lo = mid + 1;
    else hi = mid;
  }
  next.splice(lo, 0, report);
  sorted.add(next);
  return next;
}
