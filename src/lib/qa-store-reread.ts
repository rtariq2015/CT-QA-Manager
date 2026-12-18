import type { Report } from "./qa-data";
import { desktop } from "./qa-desktop";
import { saveArchivedReport } from "./qa-library";
import { log } from "./qa-logger";
import { needsParserRefresh } from "./qa-parser-upgrade";
import { startScan } from "./qa-scan-log";
import { filedReport } from "./qa-store-reports";
import type { Filings } from "./qa-store-types";

/**
 * Once per start: reads saved PDFs again when this version reads them better than the last one.
 * It works on the saved records, not on the pages' view: writing that back would make a filing
 * decision or a scanner assignment part of the record, so neither could be undone.
 */
export async function rereadSavedReports({
  storedReports,
  currentOverrides,
  setLocalReports,
  busy,
}: {
  storedReports: () => Report[];
  currentOverrides: { current: Filings };
  setLocalReports: (next: (current: Report[]) => Report[]) => void;
  busy: (active: boolean) => void;
}) {
  const candidates = storedReports().filter((report) =>
    needsParserRefresh(report, Boolean(Object.hasOwn(currentOverrides.current, report.id))),
  );
  if (!desktop() || !candidates.length) return;
  const scan = startScan("saved-catalog");
  busy(true);
  let organized = 0;
  let readingsRecovered = 0;
  let errors = 0;
  try {
    const { recoverArchivedReport } = await import("./qa-pdf");
    for (const report of candidates) {
      const start = performance.now();
      try {
        const { updated, bytes } = await recoverArchivedReport(report);
        const current = storedReports().find(({ id }) => id === report.id);
        if (
          !current ||
          current.originalUrl !== report.originalUrl ||
          !needsParserRefresh(current, Boolean(Object.hasOwn(currentOverrides.current, report.id)))
        )
          continue;
        const filed = filedReport(updated, currentOverrides.current);
        // Persist the parser revision even if the file stays where it was.
        const { saved } = await saveArchivedReport(
          filed,
          new Uint8Array(bytes),
          updated,
          undefined,
          true,
        );
        setLocalReports((all) =>
          all.map((item) =>
            item.id === report.id && item.originalUrl === report.originalUrl ? updated : item,
          ),
        );
        scan.recordRead({
          report: filed,
          cached: false,
          readMs: Math.round(performance.now() - start),
          saved,
        });
        const before = filedReport(current, currentOverrides.current);
        if (filed.autoFiled && (!before.autoFiled || filed.type !== before.type)) organized++;
        readingsRecovered += Math.max(0, filed.measurements.length - report.measurements.length);
      } catch (error) {
        scan.recordFailure(error);
        errors++;
        log("warning", "filing", `Could not reread saved PDF ${report.fileName}`);
      }
    }
    log(
      errors ? "warning" : "info",
      "filing",
      `Saved catalog check: ${candidates.length} checked, ${organized} organized, ${readingsRecovered} readings recovered, ${errors} errors`,
    );
  } finally {
    scan.finish(candidates.length);
    busy(false);
  }
}
