import { progressText } from "@/lib/qa-activity";
import { useQa } from "@/lib/qa-store";
import { useConnection, useConfiguredFolders } from "@/components/qa/LiveLog";
import { activeConfiguredScanners } from "@/lib/qa-settings";
import { scannerConnection } from "./ScannerConnection";
import { cn } from "@/lib/utils";
export function ScannerLights() {
  const qa = useQa(),
    connection = useConnection(),
    sources = useConfiguredFolders();
  const scanners = activeConfiguredScanners(sources, qa.config.units);
  const paused = !qa.settingsReady || Boolean(qa.startupError) || qa.reloadRequired;
  const rows = scanners.map((group) => ({
    group,
    status: scannerConnection(group, connection, paused),
  }));
  const allConnected =
    rows.length > 1 &&
    rows.every(
      ({ group, status }) =>
        status.state === "reachable" && group.folders.every((f) => f.enabled !== false),
    );
  return (
    <ul
      className="flex flex-wrap items-center gap-x-4 gap-y-2"
      aria-label="Scanner folder connections"
      aria-description="Folder access only, not scanner model confirmation or QA results."
    >
      {allConnected && (
        <li className="text-sm font-semibold text-ok">
          Folder checks passed · {rows.length} scanners
        </li>
      )}
      {rows.map(({ group, status }) => {
        return (
          <li
            key={group.unitId ?? group.folders[0]?.id}
            data-unit-id={group.unitId}
            data-access={status.state}
            className={allConnected ? "sr-only" : "flex items-center gap-2 text-sm"}
            title={`${group.name}: ${status.label} · ${status.at ? `last checked ${status.at}` : "not checked"}`}
          >
            <span
              role="img"
              aria-label={status.label}
              className={cn(
                "inline-block size-2.5 shrink-0 rounded-full",
                status.state === "failed"
                  ? "bg-destructive"
                  : status.state === "reachable"
                    ? "bg-ok"
                    : status.state === "paused"
                      ? "bg-warn"
                      : "bg-muted-foreground/45",
              )}
            />
            <span className="font-medium break-words">{group.name}</span>
            <span className="text-muted-foreground">
              {status.state === "disabled"
                ? "Disabled"
                : status.state === "reachable"
                  ? "Connected"
                  : status.state === "failed"
                    ? "Check failed"
                    : status.state === "paused"
                      ? "Paused"
                      : group.folders.length
                        ? "Not checked"
                        : "No folder"}
              {status.state !== "disabled" &&
                group.folders.some((source) => source.enabled === false) &&
                " · some disabled"}
            </span>
          </li>
        );
      })}
      {connection.state === "reading" && connection.total > 0 && (
        <li className="w-full min-w-0 text-xs tabular-nums">
          <div className="flex flex-wrap justify-between gap-x-2">
            <strong>{connection.scannerName ?? connection.folder}</strong>
            <span
              role="progressbar"
              aria-label={`Checking PDFs in ${connection.folder ?? "the folder"}`}
              aria-valuemin={0}
              aria-valuemax={connection.total}
              aria-valuenow={connection.done}
            >
              {connection.done} / {connection.total} PDFs
            </span>
            <span>
              {progressText(
                connection.done,
                connection.total,
                connection.at ? Date.now() - Date.parse(connection.at) : 0,
              )}
            </span>
          </div>
          <div aria-hidden className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary"
              style={{ width: Math.min(100, (100 * connection.done) / connection.total) + "%" }}
            />
          </div>
        </li>
      )}
    </ul>
  );
}
