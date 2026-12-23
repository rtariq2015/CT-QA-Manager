import { useSyncExternalStore } from "react";
import { lastRefreshResult, subscribeRefresh } from "@/lib/qa-refresh-summary";
export function RefreshResult() {
  const result = useSyncExternalStore(subscribeRefresh, lastRefreshResult, () => null);
  if (!result) return null;
  return (
    <div className="mb-3">
      <p role="status" className="text-sm leading-6 text-muted-foreground">
        <strong className="text-foreground">
          {result.targeted ? "Selected folders" : "Last refresh"} ·{" "}
          {new Date(result.at).toLocaleTimeString()}
        </strong>
        {" · "}
        {result.folders} folders checked · {result.added} new reports
        {result.partial || result.issues ? (
          <strong className="text-destructive">
            {" "}
            · {result.partial ? "Incomplete · " : ""}
            {result.issues} issues — see Log
          </strong>
        ) : (
          " · No scan issues"
        )}
      </p>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-primary">
          Refresh details by scanner
        </summary>
        <p className="my-2">
          {result.reused} duplicates reused · {result.unchanged} unchanged
        </p>
        <ul className="divide-y">
          {result.rows.map((r, i) => (
            <li key={i} className="py-2">
              <strong>{r.name}</strong> · {r.folders} folders · {r.added} new · {r.reused}{" "}
              duplicates reused · {r.unchanged} unchanged
              {(r.partial || r.issues > 0) && (
                <span className="font-medium text-destructive">
                  {" "}
                  · {r.partial ? "Incomplete · " : ""}
                  {r.issues} issues
                </span>
              )}
              {[...r.reasons].map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
              {!!r.issues && !r.reasons.size && <p>Check Review and the Log for details.</p>}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
