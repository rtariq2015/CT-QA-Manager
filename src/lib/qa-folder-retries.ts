import { kindOf } from "./qa-settings";
import type { Source } from "./qa-settings";

/** One timer per binding; a recovery or configuration change cancels the old budget. */
export function createFolderRetries(ready: (id: string) => void) {
  const rows = new Map<
    string,
    { binding: string; count: number; timer?: ReturnType<typeof setTimeout> | undefined }
  >();
  const reset = (id: string) => {
    clearTimeout(rows.get(id)?.timer);
    rows.delete(id);
  };
  return {
    fail(source: Source, code: string) {
      if (!source.id) return;
      if (source.enabled === false || !["folder-not-found", "folder-unavailable"].includes(code)) {
        // A later access denial must also cancel a pending reconnect from an earlier outage.
        reset(source.id);
        return;
      }
      const binding = JSON.stringify(source);
      if (rows.get(source.id)?.binding !== binding) reset(source.id);
      const row = rows.get(source.id) ?? { binding, count: 0 };
      rows.set(source.id, row);
      if (row.timer || row.count >= 2) return;
      row.timer = setTimeout(() => {
        row.timer = undefined;
        ready(source.id!);
      }, ++row.count * 30_000);
    },
    // An online signal can bring a pending attempt forward, never extend its budget.
    online(sources: Source[]) {
      for (const s of sources) {
        if (!s.id || kindOf(s) !== "network") continue;
        const row = rows.get(s.id);
        if (!row?.timer || row.binding !== JSON.stringify(s)) continue;
        clearTimeout(row.timer);
        row.timer = undefined;
        ready(s.id);
      }
    },
    recover: reset,
    reconcile(sources: Source[]) {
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
      for (const id of rows.keys()) reset(id);
    },
  };
}
