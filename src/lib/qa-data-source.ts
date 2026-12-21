import type { Report, ReportType } from "./qa-data";
import type { Filing } from "./qa-filings";
import type { FailedImport } from "./qa-import-failure";
import type { Config, UnitConfig } from "./qa-settings";
import type { Filings } from "./qa-store-types";

/** Snapshot boundary for isolated adapter experiments; the default provider does not use it. */
export interface QaDataSnapshot {
  config: UnitConfig;
  reports: Report[];
  filings: Filings;
  history: Filing[];
  failures: FailedImport[];
}
export interface QaDataSource {
  read(): Promise<QaDataSnapshot>;
  assignReport(id: string, unitId: string): Promise<void>;
  file(id: string, type: ReportType): Promise<void>;
  saveConfig(config: Config): Promise<UnitConfig>;
}
