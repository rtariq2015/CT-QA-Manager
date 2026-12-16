import { type VerifiedPortableSnapshot } from "./portable-snapshot-validation.mjs";
export declare const PORTABLE_ZIP_LIMITS: Readonly<{
  entries: number;
  archive: number;
  working: number;
}>;
export declare class PortableZipError extends Error {
  readonly code: string;
  constructor(code: string);
}
/** Pure bounded reader; no filesystem, network, extraction destination, permission or restore. */
export declare function readPortableZip(
  input: Uint8Array,
  options?: {
    signal?: AbortSignal;
    workingLimit?: number;
  },
): Promise<VerifiedPortableSnapshot>;
/** New archive bytes and independently verified ownership only; never save/download/transfer. */
export declare function writePortableZip(
  source: VerifiedPortableSnapshot,
  options?: {
    signal?: AbortSignal;
    workingLimit?: number;
  },
): Promise<{
  bytes: Uint8Array<ArrayBuffer>;
  snapshot: VerifiedPortableSnapshot;
}>;
