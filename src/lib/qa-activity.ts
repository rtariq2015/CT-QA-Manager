import type { Source } from "./qa-settings";

// Hints local to this computer and library. Never used to skip a scan or approve a backup.
function key(source?: Source, imported = false) {
  const root = window.ctqaPortableEnabled && window.ctqaLibraryId;
  if (!root) return;
  return source
    ? JSON.stringify([
        imported ? "ctqa-import" : "ctqa-refresh",
        root,
        source.unitId,
        source.id,
        source.bindingRevision,
      ])
    : "ctqa-backup-" + root;
}
export function completedHere(source?: Source, imported = false) {
  try {
    const k = key(source, imported);
    if (k) localStorage.setItem(k, String(Date.now()));
  } catch {
    /* optional display only */
  }
}
export function lastCompletion(source?: Source, imported = false) {
  try {
    const k = key(source, imported);
    const time = k ? Number(localStorage.getItem(k)) : 0;
    return time > 0 && time <= Date.now() ? time : 0;
  } catch {
    return 0;
  }
}
export function lastRefresh(sources: Source[]) {
  const times = sources
    .filter((s) => s.enabled !== false && s.path.trim())
    .map((s) => lastCompletion(s));
  return times.length ? Math.min(...times) : 0;
}
export function backupDue(time: number, now = Date.now()) {
  return !time || time > now || now - time >= 7 * 86400000;
}
export function progressText(done: number, total: number, elapsed: number) {
  if (total <= 0) return "Counting PDFs…";
  const pct = Math.min(100, Math.floor((100 * done) / total));
  const remaining = done > 0 ? Math.ceil(((elapsed / 1000) * (total - done)) / done) : 0;
  const estimate =
    done >= total
      ? "Finishing…"
      : done < 3 || elapsed < 2000
        ? "Estimating…"
        : remaining < 60
          ? "About " + remaining + " sec left"
          : "About " + Math.ceil(remaining / 60) + " min left";
  return pct + "% · " + estimate;
}
