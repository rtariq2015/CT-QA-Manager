import type { ReportType, Report } from "./qa-data";
import type { Filing } from "./qa-filings";
import type { FailedImport } from "./qa-import-failure";
import type { VerifiedPortableSnapshot } from "./qa-portable-snapshot";
import type { Config, UnitConfig } from "./qa-settings";
import type { QaWriteAdmission } from "./qa-write-barrier";

export type Filings = Record<string, ReportType>;
export type Schedule = Pick<Config, "days" | "dueDay">;

/** What every page can read and do through `useQa()`. */
export interface Store {
  /** Explicit test-only data-source import boundary; absent in the normal provider. */
  importLocalPdf?: (file: File, binding?: import("./qa-identity").ImportBinding) => Promise<Report>;
  config: UnitConfig;
  capturePortableSnapshot: (options?: {
    signal?: AbortSignal;
  }) => Promise<VerifiedPortableSnapshot>;
  settingsReady: boolean;
  startupError: string | null;
  /** A filing save failed; reading pauses until it is resolved. */
  filingError: string | null;
  reloadRequired: boolean;
  saveConfig: (
    config: Config,
    filings?: Filings,
    expectedBase?: string,
    admission?: QaWriteAdmission,
  ) => Promise<UnitConfig>;
  assignReport: (reportId: string, unitId: string) => Promise<void>;
  today: string;
  schedule: Schedule;
  reports: Report[];
  /** Every report read so far. During a folder scan `reports` follows up to half a second later. */
  latestReports: () => Report[];
  /** The saved record itself, without the filing decision the pages show on top of it. */
  storedReport: (id: string) => Report | undefined;
  classifyReport: (report: Report) => Report;
  addReport: (report: Report) => Report;
  pending: Report[];
  failedImports: FailedImport[];
  addFailedImport: (failure: FailedImport) => void;
  /**
   * After a complete folder scan, drops that folder's warnings which no longer apply. Warnings
   * below a path in `unread` stay, because that part of the folder was not checked.
   */
  keepSourceIssues: (
    sourceId: string,
    current: ReadonlySet<string>,
    unread: readonly string[],
  ) => void;
  /** Drops stored unreadable PDFs that have since been read and saved. */
  refreshStoredFailures: () => Promise<void>;
  markFailedImportReviewed: (failure: FailedImport) => Promise<void>;
  file: (id: string, type: ReportType, acknowledged?: boolean, note?: string) => Promise<boolean>;
  catalogReadyForScan: boolean;
  fileMatching: (
    ids: string[],
    matchKey: string,
    type: ReportType,
  ) => Promise<{ filed: number; stopped: boolean; batchId?: number }>;
  undo: (expectedBatchId?: number) => Promise<Filing | undefined>;
  filingBusy: boolean;
  lastFiling: Filing | undefined;
  history: Filing[];
  theme: "light" | "dark";
  toggleTheme: () => void;
  compact: boolean;
  toggleCompact: () => void;
  overrides: Record<string, ReportType>;
  restoreFilings: (f: Record<string, ReportType>) => Promise<boolean>;
}
