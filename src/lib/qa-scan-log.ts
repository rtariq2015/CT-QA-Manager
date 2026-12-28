import { strongestPrintedStatus } from "./qa-report-status";
import type { PdfImportResult } from "./qa-pdf";
import type { ReportType, ScannerId } from "./qa-data";
import type { FolderKind, Source } from "./qa-settings";
import { pdfReadErrorCode } from "./qa-read-error";
import { reviewReasonCode } from "./qa-triage";

export const SCAN_HISTORY_KEY = "qa-scan-history";
const HISTORY_LIMIT = 60;

export type ScanTrigger = "startup" | "scheduled" | "recovery" | "manual" | "file-change";
export interface ScanSummary {
  networkAccess?: "mapped" | "shared-account" | "shared-windows";
  trigger?: ScanTrigger;
  at: string;
  source: FolderKind | "selected-files" | "saved-catalog";
  configuredFolder?: number;
  durationMs: number;
  sourceReadMs: number;
  found: number;
  unchanged?: number;
  read: number;
  failed: number;
  empty: number;
  automaticallyFiled: Partial<Record<ReportType, number>>;
  filedForReview: number;
  cached: number;
  /** Repeated report IDs read in this scan; file totals still include these reads. */
  duplicateReads?: number;
  queuedForReview: number;
  printedNotOk: number;
  saved: number;
  archiveFailed: number;
  readTimingMs: { median: number; p95: number } | null;
  readErrors: Record<string, number>;
  reviewReasons: Record<string, number>;
  reportsByScanner: Partial<Record<ScannerId, number>>;
  sourceError?: { code: string; nativeCode?: number };
}

const increment = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

// Keep access methods for this session's support export without changing the
// portable history schema or making a library unreadable by an earlier build.
const methods = new Map<string, NonNullable<ScanSummary["networkAccess"]>>();
function storedHistory(): ScanSummary[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SCAN_HISTORY_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.slice(-HISTORY_LIMIT) as ScanSummary[] : [];
  } catch {
    return [];
  }
}

export function getScanHistory(): ScanSummary[] {
  return storedHistory().map((scan) => {
    const networkAccess = methods.get(JSON.stringify(scan));
    return networkAccess ? { ...scan, networkAccess } : scan;
  });
}

export function clearScanHistory() {
  methods.clear();
  try { localStorage.removeItem(SCAN_HISTORY_KEY); } catch { /* storage unavailable */ }
}

export function startScan(source: ScanSummary["source"], sourceReadMs = 0, configuredFolder?: number, unchanged = 0, trigger?: ScanTrigger, folder?: Source) {
  const start = performance.now();
  const timings: number[] = [];
  const seenReports = new Set<string>();
  const reviewReports = new Set<string>();
  const filedReviewReports = new Set<string>();
  const summary: ScanSummary = {
    ...(trigger ? { trigger } : {}),
    at: new Date().toISOString(), source, sourceReadMs, durationMs: 0, found: 0, read: 0,
    failed: 0, empty: 0, automaticallyFiled: {}, filedForReview: 0, cached: 0, duplicateReads: 0, queuedForReview: 0, printedNotOk: 0, saved: 0, archiveFailed: 0,
    readTimingMs: null, readErrors: {}, reviewReasons: {}, reportsByScanner: {},
    ...(unchanged ? { unchanged } : {}),
    ...(configuredFolder === undefined ? {} : { configuredFolder }),
  };
  // Record the access method only, never the host, folder path or account.
  if (source === "network" && folder) {
    if (/^[a-z]:[\\/]/i.test(folder.path.trim())) summary.networkAccess = "mapped";
    else if (/^(?:\\\\|\/\/)/.test(folder.path.trim()))
      summary.networkAccess = folder.user?.trim() ? "shared-account" : "shared-windows";
  }
  return {
    recordSourceBatch(readMs: number, unchanged: number) {
      summary.sourceReadMs += readMs;
      if (unchanged) summary.unchanged = (summary.unchanged ?? 0) + unchanged;
    },
    recordRead({ report, cached, readMs, saved, archiveError }: PdfImportResult) {
      summary.read++;
      if (seenReports.has(report.id)) summary.duplicateReads = (summary.duplicateReads ?? 0) + 1;
      seenReports.add(report.id);
      if (report.autoFiled) increment(summary.automaticallyFiled, report.type);
      if (report.autoFiled && report.needsReview && !filedReviewReports.has(report.id)) {
        filedReviewReports.add(report.id);
        summary.filedForReview++;
      }
      increment(summary.reportsByScanner, report.scanner);
      if (cached) summary.cached++;
      else timings.push(readMs);
      if (strongestPrintedStatus(report) === "NOT OK") summary.printedNotOk++;
      if (report.needsReview && !reviewReports.has(report.id)) {
        reviewReports.add(report.id);
        summary.queuedForReview++;
        increment(summary.reviewReasons, reviewReasonCode(report) ?? "review-required");
      }
      if (saved) summary.saved++;
      if (archiveError !== undefined) summary.archiveFailed++;
    },
    recordFailure(error: unknown) {
      const code = pdfReadErrorCode(error);
      if (code === "empty-pdf") summary.empty++;
      else {
        summary.failed++;
        increment(summary.readErrors, code);
      }
    },
    finish(found: number, sourceError?: ScanSummary["sourceError"]) {
      summary.found = found;
      summary.durationMs = Math.round(performance.now() - start) + sourceReadMs;
      if (sourceError) summary.sourceError = sourceError;
      timings.sort((a, b) => a - b);
      if (timings.length) {
        summary.readTimingMs = {
          median: timings[Math.ceil(timings.length * 0.5) - 1]!,
          p95: timings[Math.ceil(timings.length * 0.95) - 1]!,
        };
      }
      try {
        const { networkAccess, ...entry } = summary;
        const history = [...storedHistory(), entry].slice(-HISTORY_LIMIT);
        localStorage.setItem(SCAN_HISTORY_KEY, JSON.stringify(history));
        if (networkAccess) {
          methods.set(JSON.stringify(entry), networkAccess);
          if (methods.size > HISTORY_LIMIT) methods.delete(methods.keys().next().value!);
        }
      } catch { /* scan can finish without browser storage */ }
      return summary;
    },
  };
}
