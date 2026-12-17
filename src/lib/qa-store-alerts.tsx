import type { FailedImport } from "./qa-import-failure";

/** Warnings shown above every page when something could not be saved or checked. */
export function StoreAlerts({
  reloadRequired,
  startupError,
  filingError,
  inboxError,
  failedImports,
}: {
  reloadRequired: boolean;
  startupError: string | null;
  filingError: string | null;
  inboxError: boolean;
  failedImports: FailedImport[];
}) {
  const recoveryCount = failedImports.filter((entry) => entry.recovery).length;
  return (
    <>
      {reloadRequired && (
        <div role="alert" className="m-4 rounded border border-destructive p-4">
          Settings registry is stale. Reload the app before saving or scanning. Pending edits remain
          only in this view; reloading discards unsaved edits.
        </div>
      )}
      {startupError && (
        <div role="alert" className="m-4 rounded border border-destructive p-4">
          Settings recovery required: {startupError}. Source scans are paused; no mixed-state
          success was recorded.
        </div>
      )}
      {filingError && (
        <div role="alert" className="m-4 rounded border border-destructive p-4">
          {filingError}
        </div>
      )}
      {inboxError && (
        <div role="alert">
          Review Inbox recovery status could not be loaded. An empty queue is not confirmed.
        </div>
      )}
      {recoveryCount > 0 && (
        <div role="alert">
          {recoveryCount} Inbox recovery {recoveryCount === 1 ? "issue remains" : "issues remain"}.
          View Import issues with all units selected. Retained artifacts have not been repaired.
        </div>
      )}
    </>
  );
}
