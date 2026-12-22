import { useSyncExternalStore } from "react";
import { lastRefreshResult, subscribeRefresh } from "@/lib/qa-refresh-summary";
export function RefreshResult() {
  const result = useSyncExternalStore(subscribeRefresh, lastRefreshResult, () => null);
  if (!result) return null;
  return (
    <p role="status" className="mb-3 text-sm leading-6 text-muted-foreground">
      <strong className="text-foreground">
        {result.targeted ? "Selected folders" : "Last refresh"} ·{" "}
        {new Date(result.at).toLocaleTimeString()}
      </strong>
      {" · "}
      {result.folders} folders checked · {result.added} new reports · {result.reused} duplicates
      reused · {result.unchanged} unchanged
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
  );
}
