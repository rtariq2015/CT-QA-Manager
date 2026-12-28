import type { Report } from "./qa-data";
// Bridge to the Windows desktop program (electron/preload.cjs). Absent in a normal browser.
import type { FailedImport } from "./qa-import-failure";
import type { PdfFailureCode } from "./qa-read-error";
import type { Source } from "./qa-settings";
export interface QaPortableState {
  values: Record<string, string | null>;
  token: { rootId: string; revision: number; digest: string; identity: string };
  cacheKey: string;
  recoveryCommitted?: boolean;
}
export interface QaPortableRecovery {
  version: 1;
  token: Pick<QaPortableState["token"], "rootId" | "revision" | "digest">;
  pre: Record<string, string | null>;
  journal: string;
  target?: Record<string, string | null>;
}
declare global {
  interface Window {
    ctqaLibraryId?: string;
    ctqaPortableEnabled?: boolean;
    ctqaPortableExpected?: boolean;
    ctqaPortableRecoveryCommitted?: boolean;
    ctqaFlushPortableState?: () => boolean;
    ctqaPrepareShutdown?: () => Promise<boolean>;
  }
}

export interface CatalogMetadata {
  reportId: string;
  report?: Report;
  source?: string;
  binding?: import("./qa-identity").ImportBinding;
}

export type LoginStatus = "session" | "none" | "saved" | "legacy" | "required";
export type FolderDiagnostic = { code: string; nativeCode?: number };
export type FolderPreparation =
  | { ok: true; driveRestored?: boolean }
  | { ok: false; error: string; diagnostic: FolderDiagnostic };
export type FolderStart =
  | { ok: true; id: string; total: number; driveRestored?: boolean }
  | { ok: false; error: string; diagnostic: FolderDiagnostic };
export interface FolderBatch {
  issues?: FolderIssue[];
  /** `savedReportId`: this exact PDF is already saved, but not yet connected to a scanner. */
  files: {
    name: string;
    data: Uint8Array;
    sourceKey?: string;
    relativePath?: string;
    savedReportId?: string;
  }[];
  unreadableFiles: string[];
  unchanged: number;
  done: boolean;
}

export interface FolderIssue {
  name: string;
  relativePath: string;
  code: "source-unsafe" | "archive-integrity" | "pdf-read-failed";
  reason?: string;
  reportIds?: string[];
}

export interface NativeCaptureMember {
  id: string;
  name: string;
  kind: "catalog-metadata" | "report-pdf" | "inbox-pdf" | "inbox-metadata" | "inbox-ack";
  byteLength: number;
  sha256: string;
}
export interface NativeCaptureStart {
  token: string;
  epoch: number;
  inventoryDigest: string;
  settingsPresent: boolean;
  nativeVerified: false;
  backupComplete: false;
  members: NativeCaptureMember[];
  catalog: {
    key: string;
    record: import("../../electron/portable-snapshot-schema.mjs").CatalogRecord;
    memberName: string;
  }[];
  inbox: {
    entry: { id: string; reviewed?: boolean };
    metadata: string;
    pdf: string;
    token: string;
  }[];
  acknowledgements: {
    name: string;
    value: { version: 1; id: string; token: string; acknowledged: true };
  }[];
}
export interface CaptureBridge {
  beginCapture(): Promise<NativeCaptureStart>;
  readCaptureMember(
    token: string,
    epoch: number,
    id: string,
  ): Promise<{ id: string; byteLength: number; sha256: string; bytes: Uint8Array }>;
  finishCapture(
    token: string,
    epoch: number,
    digest: string,
  ): Promise<{
    alreadyFinished: boolean;
    nativeVerified: true;
    backupComplete: false;
    inventoryDigest?: string;
  }>;
  cancelCapture(token: string, epoch: number): Promise<{ cancelled: true }>;
}
export interface DesktopBridge extends Partial<CaptureBridge> {
  setDisplaySize?: (percent: number) => void;
  /** Refuses while an unfinished folder setup from an earlier version is present. */
  assertSetupAvailable?(): Promise<void>;
  /** An existing folder the user picked, or null. Nothing is created. */
  pickPreview?(): Promise<{ id: string; path: string } | null>;
  nextPreview?(id: string): Promise<{ files: Uint8Array[]; total: number; done: boolean }>;
  endPreview?(id: string): Promise<void>;
  pickSetupFolder?(): Promise<string | null>;
  readQaState?(legacy?: {
    values: Record<string, string | null>;
    journalPending: boolean;
    cacheKey: string | null;
    journal?: string | null;
    recovery?: QaPortableRecovery | null;
  }): QaPortableState;
  compareQaState?(
    expected: QaPortableState["token"],
    values: Record<string, string | null>,
  ): QaPortableState;
  resolveImport?(
    report: Report,
    sourceKey?: string,
    binding?: import("./qa-identity").ImportBinding,
  ): Promise<{ report?: Report; conflict?: string; contentVariantOf?: string[] }>;
  /** Every saved report, or only those whose PDF content has this digest. */
  listCatalog(digest?: string): Promise<Report[]>;
  saveFailedImport(
    name: string,
    code: PdfFailureCode,
    bytes: Uint8Array,
    binding?: import("./qa-identity").ImportBinding,
  ): Promise<FailedImport | null>;
  listFailedImports(): Promise<FailedImport[]>;
  /** Of these stored PDFs, the ones the library now holds a report from. */
  settledFailedImports(ids: string[]): Promise<string[]>;
  openFailedImport(id: string): Promise<Uint8Array>;
  reviewFailedImport(id: string, token?: string): Promise<void>;
  compareSettings?(expected: string | null, next: string | null): Promise<void>;
  readSettings(): Promise<string | null>;
  saveSettings(json: string): Promise<void>;
  forgetLogin(source: Source): Promise<void>;
  saveLogin(source: Source, password: string, remember?: boolean): Promise<void>;
  approveLegacyLogin(source: Source): Promise<boolean>;
  loginStatus(source: Source): Promise<LoginStatus>;
  mappedSharePath?(source: Source): Promise<string | null>;
  prepareNetworkFolder?(source: Source): Promise<FolderPreparation>;
  saveCopy(
    rel: string,
    data: Uint8Array,
    previous?: string[],
    metadata?: CatalogMetadata,
  ): Promise<{
    ok: boolean;
    path?: string;
    existed?: boolean;
    error?: string;
    catalogError?: string;
    originalUrl?: string;
  }>;
  openLibrary(): Promise<{ ok: boolean; path: string; error?: string }>;
  recoverLibrary?(): Promise<{ target: string; backup: string; reports: number } | null>;
  monthlyPdf?(): Promise<Uint8Array>;
  programSpace?(): Promise<number | null>;
  backupDestination(): Promise<string | null>;
  chooseBackupDestination(): Promise<string | null>;
  disconnectBackupDestination(): Promise<void>;
  writeOffsiteBackup(settings?: string): Promise<string>;
  testFolder(
    s: Source,
    password?: string,
  ): Promise<{ ok: boolean; error?: string; diagnostic?: FolderDiagnostic }>;
  portableFolder?(source: Source): Promise<{ path: string; id: string } | null>;
  onLocalChange?(callback: (id: string, revision: number, available: boolean) => void): () => void;
  startFolderScan(s: Source, restoreDrive?: boolean): Promise<FolderStart>;
  nextFolderBatch(id: string): Promise<FolderBatch>;
  endFolderScan(id: string): Promise<void>;
}
/** Public contextBridge values are copied data, never renderer-local tagged Errors. */
export type CaptureEnvelope<T> =
  | { version: 1; ok: true; nativeDrained: boolean; value: T }
  | { version: 1; ok: false; nativeDrained: boolean; code: string };
export type RawCaptureBridge = {
  [K in keyof CaptureBridge]: (
    ...args: Parameters<CaptureBridge[K]>
  ) => Promise<CaptureEnvelope<Awaited<ReturnType<CaptureBridge[K]>>>>;
};
export type RawDesktopBridge = Omit<DesktopBridge, keyof CaptureBridge> & Partial<RawCaptureBridge>;
const captureCodes = new Set([
  "CAPTURE_FAILED",
  "CAPTURE_REQUESTER",
  "CAPTURE_BUSY",
  "CAPTURE_READ_BUSY",
  "CAPTURE_TOKEN",
  "CAPTURE_MEMBER",
  "CAPTURE_INCOMPLETE",
  "CAPTURE_CANCELLED",
  "CAPTURE_TIMEOUT",
  "CAPTURE_ADMISSION_TIMEOUT",
  "CAPTURE_UNVERIFIABLE",
  "CAPTURE_INVENTORY_BLOCKED",
  "CAPTURE_FINAL_CHANGED",
  "CAPTURE_GENERATION_CHANGED",
  "CAPTURE_MEMBER_CHANGED",
  "CAPTURE_CLEANUP_UNCERTAIN",
]);
function captureValue(envelope: unknown, terminal: boolean): unknown {
  const descriptors =
    envelope && typeof envelope === "object" && !Array.isArray(envelope)
      ? Object.getOwnPropertyDescriptors(envelope)
      : {};
  const expected =
    descriptors["ok"] &&
    Object.hasOwn(descriptors["ok"], "value") &&
    descriptors["ok"].value === true
      ? ["version", "ok", "nativeDrained", "value"]
      : ["version", "ok", "nativeDrained", "code"];
  if (
    Reflect.ownKeys(descriptors).length !== expected.length ||
    !expected.every((k) => descriptors[k] && Object.hasOwn(descriptors[k], "value"))
  )
    throw new Error("CAPTURE_ENVELOPE");
  const version = descriptors["version"]!.value,
    ok = descriptors["ok"]!.value,
    drained = descriptors["nativeDrained"]!.value;
  if (
    version !== 1 ||
    typeof ok !== "boolean" ||
    typeof drained !== "boolean" ||
    (ok && drained !== terminal) ||
    (!ok && !captureCodes.has(descriptors["code"]!.value))
  )
    throw new Error("CAPTURE_ENVELOPE");
  if (!ok) {
    const error = new Error(descriptors["code"]!.value);
    if (drained) Object.defineProperty(error, "nativeDrained", { value: true });
    throw error;
  }
  return descriptors["value"]!.value;
}
const desktopFacades = new WeakMap<RawDesktopBridge, DesktopBridge>();
/** Capture-only adapter: only validated copied data can grant terminal cleanup authority. */
export function adaptDesktopBridge(raw: RawDesktopBridge): DesktopBridge {
  const cached = desktopFacades.get(raw);
  if (cached) return cached;
  const names = ["beginCapture", "readCaptureMember", "finishCapture", "cancelCapture"] as const;
  // The guard proves no raw capture function can escape unwrapped in this branch.
  if (!names.some((name) => typeof raw[name] === "function"))
    return raw as unknown as DesktopBridge;
  // Dynamic key-preserving construction retains every noncapture property and receiver.
  // Capture signatures are installed separately, only after envelope unwrapping.
  const noncapture = Object.fromEntries(
    Object.entries(raw)
      .filter(([key]) => !names.some((name) => name === key))
      .map(([key, value]) => [key, typeof value === "function" ? value.bind(raw) : value]),
  ) as unknown as Omit<DesktopBridge, keyof CaptureBridge>;
  const facade: DesktopBridge = noncapture;
  for (const name of names) {
    const method = raw[name];
    if (typeof method !== "function") continue;
    Object.defineProperty(facade, name, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: async (...args: unknown[]) => {
        let result: unknown;
        try {
          result = await (method as (...args: unknown[]) => Promise<unknown>).apply(raw, args);
        } catch {
          throw new Error("CAPTURE_TRANSPORT");
        }
        return captureValue(result, name === "finishCapture" || name === "cancelCapture");
      },
    });
  }
  desktopFacades.set(raw, facade);
  return facade;
}
export const desktop = (): DesktopBridge | undefined => {
  const raw =
    typeof window === "undefined"
      ? undefined
      : (window as unknown as { ctqaDesktop?: RawDesktopBridge }).ctqaDesktop;
  return raw ? adaptDesktopBridge(raw) : undefined;
};
