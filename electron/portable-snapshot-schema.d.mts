import type { Report, ReportType } from "../src/lib/qa-data";
import type { UnitConfig, Source } from "../src/lib/qa-settings";
export const SNAPSHOT_LIMITS: Readonly<{
  reports: number;
  inbox: number;
  members: number;
  metadata: number;
  payload: number;
  totalPayload: number;
  depth: number;
  inboxMetadata: number;
  inboxAck: number;
}>;
export class SnapshotError extends Error {
  readonly code: string;
  constructor(code: string);
}
export function rejectSnapshot(code?: string): never;
export function boundedSnapshotJson(text: string, limit?: number): unknown;
export function snapshotRelativePath(value: unknown): string;
export function snapshotPathsUnique(paths: unknown[]): void;
export function canonical(value: unknown): string;
export type PortableSettings = Omit<UnitConfig, "sources"> & {
  sources: Omit<Source, "path" | "user" | "credentialTarget">[];
};
export interface SnapshotMember {
  name: string;
  kind: "report-pdf" | "inbox-pdf" | "inbox-metadata" | "inbox-ack" | "inbox-opaque";
  byteLength: number;
  sha256: string;
}
export interface CatalogRecord {
  version: 1;
  report: Omit<Report, "originalUrl">;
  path: string;
  digest: string;
  sources?: Record<string, string>;
  scopedSources?: string[];
  occurrences?: {
    source: string;
    sourceId: string;
    unitId: string;
    bindingRevision: number;
    relativePath: string | null;
  }[];
}
export interface SnapshotCatalogEntry {
  key: string;
  record: CatalogRecord;
  pathDisposition: "inactive-history";
  destination: string | null;
  payload: string;
}
export interface SnapshotInboxArtifact {
  role: "metadata" | "pdf" | "ack" | "orphan";
  originalName: string;
  status: "present" | "missing" | "unverifiable";
  member?: string;
}
export interface SnapshotInboxEntry {
  id: string;
  state: "valid" | "partial" | "damaged" | "unverifiable" | "orphan";
  artifacts: SnapshotInboxArtifact[];
  acknowledgement: "none" | "legacy-reviewed" | "sidecar" | "unverifiable";
}
export interface SnapshotBlocker {
  code: string;
  reportId?: string;
  inboxId?: string;
}
export interface PortableSnapshotManifest {
  kind: "ctqa-portable-snapshot";
  version: 1;
  createdAt: string;
  app: { id: "ctqa-manager"; settingsSchema: 3; catalogVersion: 1; parserRevision: 2 };
  completeness: "complete" | "incomplete";
  settings: PortableSettings;
  locationHints: { sourceId: string; path: string; disposition: "inactive" }[];
  catalog: SnapshotCatalogEntry[];
  filings: { reportId: string; type: ReportType; sha256: string; byteLength: number }[];
  inbox: SnapshotInboxEntry[];
  history: {
    coverage: "current-session-only" | "unavailable";
    entries: {
      id: string;
      type: ReportType;
      previous?: ReportType;
      at: number;
      batchId?: number;
      note?: string;
    }[];
  };
  members: SnapshotMember[];
}
export function validatePortableSettings(settings: unknown): PortableSettings;
export function parseSnapshotManifest(text: string): {
  manifest: PortableSnapshotManifest;
  blockers: SnapshotBlocker[];
};
