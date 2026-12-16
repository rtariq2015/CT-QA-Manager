import {
  type PortableSnapshotManifest,
  type SnapshotBlocker,
  type PortableSettings,
} from "./portable-snapshot-schema.mjs";
export type {
  PortableSnapshotManifest,
  SnapshotMember,
  PortableSettings,
  SnapshotInboxEntry,
} from "./portable-snapshot-schema.mjs";
export { SnapshotError, SNAPSHOT_LIMITS } from "./portable-snapshot-schema.mjs";
export interface PayloadInput {
  name: string;
  bytes: Uint8Array;
}
type DeepReadonly<T> = T extends object
  ? {
      readonly [K in keyof T]: DeepReadonly<T[K]>;
    }
  : T;
export interface VerifiedPortableSnapshot {
  readonly manifest: DeepReadonly<PortableSnapshotManifest>;
  readonly manifestSha256: string;
  readonly verification: "sha256-integrity-only";
}
/** Supplied local inventory only. No fetch, file access, ZIP parsing or restore operation. */
export declare function validatePortableSnapshot(
  text: string,
  inventory: readonly PayloadInput[],
): Promise<VerifiedPortableSnapshot>;
/** Authentic private status; metadata/payload validation does not imply eligibility. */
export declare function portableSnapshotStatus(value: VerifiedPortableSnapshot): {
  completeness: "complete" | "incomplete";
  blockers: SnapshotBlocker[];
};
/** Invalidate private ownership, including all planner/read/status access. */
export declare function disposePortableSnapshot(value: VerifiedPortableSnapshot): void;
export declare function readSnapshotPayload(
  value: VerifiedPortableSnapshot,
  name: string,
): Uint8Array<ArrayBuffer>;
export interface RestoreTargetDescription {
  settings: PortableSettings | null;
  reports: {
    reportId: string;
    sha256: string;
  }[];
  members: string[];
}
export interface PortableRestorePlan {
  kind: "ctqa-restore-plan";
  restored: false;
  mutations: 0;
  eligible: boolean;
  requiresEngineVerification: true;
  permissionsGranted: false;
  blockers: SnapshotBlocker[];
  conflicts: SnapshotBlocker[];
  requiredRebinding: {
    sourceId: string;
    unitId: string;
    bindingRevision: number;
    requirement: "explicit-fresh-permission";
  }[];
  files: {
    destination: string;
    payload: string;
    reportId: string;
  }[];
  historyDisposition: "provenance-only";
}
/** A declaration-only empty-target plan; neither a filesystem check nor a successful restoration. */
export declare function planPortableRestore(
  value: VerifiedPortableSnapshot,
  targetText: string,
): DeepReadonly<PortableRestorePlan>;
