import { kindOf } from "./qa-settings";
import type { Source } from "./qa-settings";

/** One timer per binding. Only transient network failures keep a slow recovery timer. */
export function createFolderRetries(ready: (id: string) => void) {
  const paused = new Map<string, string>();
  const rows = new Map<
    string,
    { binding: string; count: number; timer?: ReturnType<typeof setTimeout> | undefined }
  >();
  const reset = (id: string) => {
    clearTimeout(rows.get(id)?.timer);
    rows.delete(id);
    paused.delete(id);
  };
  return {
    fail(source: Source, code: string) {
      if (!source.id) return;
      if (source.enabled === false || !["folder-not-found", "folder-unavailable"].includes(code)) {
        // A later access denial must also cancel a pending reconnect from an earlier outage.
        reset(source.id);
        if (
          kindOf(source) === "network" &&
          [
            "guest-blocked",
            "credential-conflict",
            "network-login-failed",
            "network-login-unknown",
            "network-login-approval",
            "folder-access-denied",
            "source-unsafe",
          ].includes(code)
        )
          paused.set(source.id, JSON.stringify(source));
        return;
      }
      paused.delete(source.id);
      const binding = JSON.stringify(source);
      if (rows.get(source.id)?.binding !== binding) reset(source.id);
      const row = rows.get(source.id) ?? { binding, count: 0 };
      rows.set(source.id, row);
      if (row.timer || (row.count >= 2 && kindOf(source) !== "network")) return;
      const delay = [30, 60, 120][row.count] ?? 300;
      row.count++;
      row.timer = setTimeout(() => {
        row.timer = undefined;
        ready(source.id!);
      }, delay * 1000);
    },
    // An online signal can bring a pending attempt forward, never extend its budget.
    online(sources: Source[]) {
      for (const s of sources) {
        if (!s.id || kindOf(s) !== "network") continue;
        const row = rows.get(s.id);
        if (!row?.timer || row.count > 2 || row.binding !== JSON.stringify(s)) continue;
        clearTimeout(row.timer);
        row.timer = undefined;
        ready(s.id);
      }
    },
    blocked: (s: Source) => !!s.id && paused.get(s.id) === JSON.stringify(s),
    pending: (id: string) => rows.has(id),
    recover: reset,
    reconcile(sources: Source[]) {
      for (const [id, binding] of paused)
        if (!sources.some((s) => s.id === id && JSON.stringify(s) === binding)) paused.delete(id);
      for (const [id, row] of rows) {
        if (
          !sources.some(
            (s) => s.id === id && s.enabled !== false && JSON.stringify(s) === row.binding,
          )
        )
          reset(id);
      }
    },
    dispose() {
      paused.clear();
      for (const id of rows.keys()) reset(id);
    },
  };
}
