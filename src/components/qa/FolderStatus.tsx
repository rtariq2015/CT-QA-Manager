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
  return (
    <ul
      className="flex flex-wrap items-center gap-x-4 gap-y-2"
      aria-label="Scanner folder connections"
      aria-description="Folder access only, not scanner model confirmation or QA results."
    >
      {scanners.map((group) => {
        const status = scannerConnection(group, connection, paused);
        return (
          <li
            key={group.unitId ?? group.folders[0]?.id}
            data-unit-id={group.unitId}
            className="flex items-center gap-2 text-xs"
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
        <li className="text-xs tabular-nums text-muted-foreground">
          <span
            role="progressbar"
            aria-label={`Checking PDFs in ${connection.folder ?? "the folder"}`}
            aria-valuemin={0}
            aria-valuemax={connection.total}
            aria-valuenow={connection.done}
          >
            {connection.done} / {connection.total} PDFs
          </span>
        </li>
      )}
    </ul>
  );
}
