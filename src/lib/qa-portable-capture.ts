import type {
  CaptureBridge,
  DesktopBridge,
  NativeCaptureStart,
  NativeCaptureMember,
} from "./qa-desktop";
import type { UnitConfig } from "./qa-settings";
import { parseSettingsJson, normalizeConfig, SETTINGS_KEY } from "./qa-settings";
import type { Report, ReportType } from "./qa-data";
import type { FailedImport } from "./qa-import-failure";
import { holdQaWrites, qaWriteGeneration } from "./qa-write-barrier";
import { waitForImports } from "./qa-import-gate";
import { parseFilings, SETTINGS_JOURNAL } from "./qa-settings-transaction";
import {
  canonical,
  snapshotRelativePath,
  type PortableSnapshotManifest,
  type SnapshotMember,
} from "../../electron/portable-snapshot-schema.mjs";
import { sha256 } from "../../electron/unit-schema.mjs";
import { verifyExportPdfBytes } from "./qa-export-pdf";
import {
  validatePortableSnapshot,
  portableSnapshotStatus,
  disposePortableSnapshot,
  type VerifiedPortableSnapshot,
  type PortableSettings,
  type PayloadInput,
} from "./qa-portable-snapshot";
export interface CaptureProviderState {
  ready: boolean;
  generation: number;
  config: UnitConfig;
  reports: Report[];
  failures: FailedImport[];
  reviewed: string[];
  filings: Record<string, ReportType>;
  history: PortableSnapshotManifest["history"]["entries"];
}
export interface CaptureContext {
  bridge: DesktopBridge;
  current(): CaptureProviderState;
  uncertain(): void;
}
function fail(code: string): never {
  throw new Error(code);
}
const hex = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
function portable(config: UnitConfig): PortableSettings {
  return {
    schemaVersion: 3,
    units: structuredClone(config.units),
    identifierMappings: structuredClone(config.identifierMappings),
    assignments: structuredClone(config.assignments),
    sources: config.sources.map((s) => {
      if (
        typeof s.id !== "string" ||
        typeof s.unitId !== "string" ||
        typeof s.bindingRevision !== "number" ||
        (s.kind !== "local" && s.kind !== "network")
      )
        fail("CAPTURE_SOURCE_UNVERIFIED");
      return {
        id: s.id,
        unitId: s.unitId,
        bindingRevision: s.bindingRevision,
        name: s.name,
        kind: s.kind,
        ...(s.scanner === undefined ? {} : { scanner: s.scanner }),
      };
    }),
    dueDay: config.dueDay,
    days: config.days,
    sync: config.sync,
  };
}
function registry(config: UnitConfig) {
  return canonical({
    settings: portable(config),
    hints: config.sources.map((s) => ({ sourceId: s.id, path: s.path, disposition: "inactive" })),
  });
}
function withoutUrl(report: Report) {
  const { originalUrl: _url, ...rest } = report;
  return rest;
}
function sameReports(provider: Report[], native: NativeCaptureStart["catalog"]) {
  if (provider.length !== native.length) return false;
  const rows = new Map(native.map((c) => [c.record.report.id, c.record.report]));
  return (
    new Set(provider.map((r) => r.id)).size === provider.length &&
    provider.every((r) => rows.has(r.id) && canonical(withoutUrl(r)) === canonical(rows.get(r.id)))
  );
}
function beginShape(v: NativeCaptureStart) {
  if (
    !v ||
    Object.keys(v).sort().join() !==
      [
        "token",
        "epoch",
        "inventoryDigest",
        "settingsPresent",
        "nativeVerified",
        "backupComplete",
        "members",
        "catalog",
        "inbox",
        "acknowledgements",
      ]
        .sort()
        .join() ||
    !hex(v.token) ||
    !hex(v.inventoryDigest) ||
    !Number.isSafeInteger(v.epoch) ||
    v.epoch < 1 ||
    v.nativeVerified !== false ||
    v.backupComplete !== false ||
    typeof v.settingsPresent !== "boolean" ||
    !Array.isArray(v.members) ||
    v.members.length > 4096 ||
    !Array.isArray(v.catalog) ||
    v.catalog.length > 1000 ||
    !Array.isArray(v.inbox) ||
    v.inbox.length > 1000 ||
    !Array.isArray(v.acknowledgements)
  )
    fail("CAPTURE_RESPONSE");
  const ids = new Set(),
    names = new Set();
  let total = 0;
  for (const m of v.members) {
    if (
      !m ||
      typeof m.id !== "string" ||
      !/^[a-f0-9]{48}$/.test(m.id) ||
      ids.has(m.id) ||
      typeof m.name !== "string" ||
      m.name.length > 4096 ||
      names.has(m.name) ||
      !hex(m.sha256) ||
      !Number.isSafeInteger(m.byteLength) ||
      m.byteLength < 0 ||
      m.byteLength > 32 * 1024 * 1024 ||
      !["catalog-metadata", "report-pdf", "inbox-pdf", "inbox-metadata", "inbox-ack"].includes(
        m.kind,
      )
    )
      fail("CAPTURE_RESPONSE");
    ids.add(m.id);
    names.add(m.name);
    total += m.byteLength;
    if (total > 264 * 1024 * 1024) fail("CAPTURE_RESOURCE_LIMIT");
  }
}
function ownedBytes(input: Uint8Array, length: number): Uint8Array<ArrayBuffer> {
  try {
    const proto = Object.getPrototypeOf(Uint8Array.prototype);
    if (
      Reflect.apply(Object.getOwnPropertyDescriptor(proto, Symbol.toStringTag)!.get!, input, []) !==
        "Uint8Array" ||
      Reflect.apply(Object.getOwnPropertyDescriptor(proto, "byteLength")!.get!, input, []) !==
        length
    )
      fail("CAPTURE_RESPONSE");
    const buffer = Reflect.apply(Object.getOwnPropertyDescriptor(proto, "buffer")!.get!, input, []);
    Reflect.apply(
      Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!,
      buffer,
      [],
    );
    const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resizable")?.get;
    if (resizable && Reflect.apply(resizable, buffer, [])) fail("CAPTURE_RESPONSE");
    const bytes = new Uint8Array(length);
    Uint8Array.prototype.set.call(bytes, input);
    return bytes;
  } catch {
    fail("CAPTURE_RESPONSE");
  }
}
async function digest(bytes: Uint8Array<ArrayBuffer>) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
/** Explicit local request only. No filesystem mutation, export, download or restore. */
export async function capturePortableSnapshot(
  context: CaptureContext,
  options: { signal?: AbortSignal } = {},
): Promise<VerifiedPortableSnapshot> {
  const bridge = context.bridge;
  if (
    !bridge?.beginCapture ||
    !bridge.readCaptureMember ||
    !bridge.finishCapture ||
    !bridge.cancelCapture
  )
    fail("CAPTURE_UNAVAILABLE");
  const native = bridge as DesktopBridge & CaptureBridge;
  const hold = await holdQaWrites(options);
  let retainHold = false;
  try {
    await waitForImports();
    return await hold.run(async () => {
      let start: NativeCaptureStart | undefined,
        beginAttempted = false,
        drained = false,
        published = false,
        verified: VerifiedPortableSnapshot | undefined;
      let cancellation: Promise<void> | undefined;
      const inputs: PayloadInput[] = [];
      const cancel = () => {
        if (!start || drained) return;
        cancellation ??= native.cancelCapture(start.token, start.epoch).then(
          (result) => {
            if (result?.cancelled !== true) fail("CAPTURE_RESPONSE");
            drained = true;
          },
          (error) => {
            if (error?.nativeDrained === true) drained = true;
            else throw error;
          },
        );
        void cancellation.catch(() => {});
      };
      const check = () => {
        if (options.signal?.aborted) fail("CAPTURE_ABORTED");
      };
      options.signal?.addEventListener("abort", cancel, { once: true });
      try {
        check();
        if (!context.current().ready || localStorage.getItem(SETTINGS_JOURNAL))
          fail("CAPTURE_NOT_READY");
        beginAttempted = true;
        try {
          start = structuredClone(await native.beginCapture());
        } catch (error) {
          if ((error as { nativeDrained?: boolean })?.nativeDrained) drained = true;
          throw error;
        }
        beginShape(start);
        check();
        const state = structuredClone(context.current()),
          generation = state.generation,
          globalGeneration = qaWriteGeneration();
        const local = localStorage.getItem(SETTINGS_KEY),
          filings = localStorage.getItem("qa-filings");
        if (!state.ready || !local || localStorage.getItem(SETTINGS_JOURNAL))
          fail("CAPTURE_NOT_READY");
        if (
          registry(normalizeConfig(JSON.parse(local))) !== registry(state.config) ||
          canonical(parseFilings(filings)) !== canonical(state.filings)
        )
          fail("CAPTURE_STALE_LOCAL");
        const rawNative = await native.readSettings();
        check();
        if (
          !rawNative ||
          rawNative.length > 8 * 1024 * 1024 ||
          !start.settingsPresent ||
          registry(parseSettingsJson(rawNative)) !== registry(state.config)
        )
          fail("CAPTURE_STALE_NATIVE");
        if (
          !sameReports(state.reports, start.catalog) ||
          state.failures.some((f) => !f.archived || f.recovery || f.original)
        )
          fail("CAPTURE_UNARCHIVED_STATE");
        const visible = start.inbox.filter(
          (i) =>
            i.entry.reviewed !== true &&
            !start!.acknowledgements.some((a) => a.value.id === i.entry.id),
        );
        if (
          visible.length !== state.failures.length ||
          visible.some(
            (i) => !state.failures.some((f) => f.id === i.entry.id && f.inboxToken === i.token),
          )
        )
          fail("CAPTURE_STALE_INBOX");
        for (const key of state.reviewed) {
          // Provider keys bind the exact observed artifact snapshot, not a filename.
          // Unbound session-only IDs cannot establish retained native acknowledgement.
          let pair: unknown;
          try {
            pair = JSON.parse(key);
          } catch {
            fail("CAPTURE_REVIEWED_UNVERIFIED");
          }
          if (
            !Array.isArray(pair) ||
            pair.length !== 2 ||
            !pair.every((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)) ||
            JSON.stringify(pair) !== key
          )
            fail("CAPTURE_REVIEWED_UNVERIFIED");
          const [id, token] = pair as [string, string];
          const entry = start.inbox.find((i) => i.entry.id === id && i.token === token);
          if (
            !entry ||
            (entry.entry.reviewed !== true &&
              !start.acknowledgements.some(
                (a) =>
                  a.value.id === id && a.value.token === token && a.value.acknowledged === true,
              ))
          )
            fail("CAPTURE_REVIEWED_UNVERIFIED");
        }
        const byName = new Map(start.members.map((m) => [m.name, m]));
        const payloadName = (name: string) => "payloads/" + sha256(name);
        const members: SnapshotMember[] = start.members
          .filter((m) => m.kind !== "catalog-metadata")
          .map((m) => ({
            name: payloadName(m.name),
            kind: m.kind as SnapshotMember["kind"],
            byteLength: m.byteLength,
            sha256: m.sha256,
          }));
        const catalog = start.catalog.map((c) => {
          const member = byName.get(c.memberName);
          if (!member || member.kind !== "report-pdf") fail("CAPTURE_DESTINATION_UNRESOLVED");
          snapshotRelativePath(c.memberName);
          const unit = state.config.units.find((u) => u.id === c.record.report.identity?.unitId);
          if (!unit || c.memberName.split("/")[0] !== unit.archiveRoot)
            fail("CAPTURE_DESTINATION_UNRESOLVED");
          return {
            key: c.key,
            record: c.record,
            pathDisposition: "inactive-history" as const,
            destination: c.memberName,
            payload: payloadName(member.name),
          };
        });
        const usedCatalog = new Set<string>();
        for (const member of start.members) {
          check();
          const result = await native.readCaptureMember(start.token, start.epoch, member.id);
          check();
          if (
            result?.id !== member.id ||
            result.byteLength !== member.byteLength ||
            result.sha256 !== member.sha256
          )
            fail("CAPTURE_RESPONSE");
          const bytes = ownedBytes(result.bytes, member.byteLength);
          if ((await digest(bytes)) !== member.sha256) fail("CAPTURE_PAYLOAD_MISMATCH");
          check();
          if (member.kind === "catalog-metadata") {
            const match = /^\.catalog\/([a-f0-9]{64})\.json$/.exec(member.name),
              row = match && catalog.find((c) => c.key === match[1]);
            if (
              !row ||
              canonical(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))) !==
                canonical(row.record)
            )
              fail("CAPTURE_CATALOG_MISMATCH");
            usedCatalog.add(row.key);
            bytes.fill(0);
          } else {
            if (member.kind === "report-pdf")
              await verifyExportPdfBytes(bytes, member.sha256, options);
            check();
            inputs.push({ name: payloadName(member.name), bytes });
          }
        }
        if (usedCatalog.size !== catalog.length) fail("CAPTURE_CATALOG_MISMATCH");
        const manifest: PortableSnapshotManifest = {
          kind: "ctqa-portable-snapshot",
          version: 1,
          createdAt: new Date().toISOString(),
          app: { id: "ctqa-manager", settingsSchema: 3, catalogVersion: 1, parserRevision: 2 },
          completeness: "complete",
          settings: portable(state.config),
          locationHints: state.config.sources.map((s) => ({
            sourceId: s.id!,
            path: s.path,
            disposition: "inactive",
          })),
          catalog,
          filings: Object.entries(state.filings).map(([reportId, type]) => {
            const row = catalog.find((c) => c.record.report.id === reportId),
              member = row && members.find((m) => m.name === row.payload);
            if (!row || !member) fail("CAPTURE_ORPHAN_FILING");
            return { reportId, type, sha256: row.record.digest, byteLength: member.byteLength };
          }),
          inbox: start.inbox.map((i) => {
            const ack = start!.acknowledgements.find((a) => a.value.id === i.entry.id);
            const artifact = (name: string, role: "metadata" | "pdf" | "ack") => {
              const nativeName = "Review Inbox/" + name;
              if (!byName.has(nativeName)) fail("CAPTURE_INBOX_MISMATCH");
              return {
                role,
                originalName: name,
                status: "present" as const,
                member: payloadName(nativeName),
              };
            };
            return {
              id: i.entry.id,
              state: "valid" as const,
              acknowledgement: ack
                ? ("sidecar" as const)
                : i.entry.reviewed
                  ? ("legacy-reviewed" as const)
                  : ("none" as const),
              artifacts: [
                artifact(i.metadata, "metadata"),
                artifact(i.pdf, "pdf"),
                ...(ack ? [artifact(ack.name, "ack")] : []),
              ],
            };
          }),
          history: {
            coverage: "current-session-only",
            entries: state.history.map((h) => ({
              id: h.id,
              type: h.type,
              at: h.at,
              ...(h.previous === undefined ? {} : { previous: h.previous }),
              ...(h.note === undefined ? {} : { note: h.note }),
              ...(h.batchId === undefined ? {} : { batchId: h.batchId }),
            })),
          },
          members,
        };
        verified = await validatePortableSnapshot(JSON.stringify(manifest), inputs);
        check();
        const status = portableSnapshotStatus(verified);
        if (status.completeness !== "complete" || status.blockers.length)
          fail("CAPTURE_INELIGIBLE");
        const sealed = await native.finishCapture(start.token, start.epoch, start.inventoryDigest);
        if (
          sealed?.nativeVerified !== true ||
          sealed.backupComplete !== false ||
          sealed.alreadyFinished !== false ||
          sealed.inventoryDigest !== start.inventoryDigest
        )
          fail("CAPTURE_RESPONSE");
        drained = true;
        if (cancellation) await cancellation;
        options.signal?.removeEventListener("abort", cancel);
        // Final synchronous publication: no await/callback follows these checks
        // before authentic immutable ownership is designated as the result.
        check();
        const current = context.current();
        if (
          !current.ready ||
          current.generation !== generation ||
          qaWriteGeneration() !== globalGeneration ||
          localStorage.getItem(SETTINGS_KEY) !== local ||
          localStorage.getItem("qa-filings") !== filings ||
          localStorage.getItem(SETTINGS_JOURNAL)
        )
          fail("CAPTURE_LOCAL_CHANGED");
        published = true;
        return verified;
      } catch (error) {
        if ((error as { nativeDrained?: boolean })?.nativeDrained) drained = true;
        throw new Error(
          error instanceof Error && /^(?:CAPTURE_[A-Z_]+|LOCK_UNAVAILABLE)/.test(error.message)
            ? error.message.split(":")[0]
            : "CAPTURE_FAILED",
        );
      } finally {
        options.signal?.removeEventListener("abort", cancel);
        if (!published && verified) disposePortableSnapshot(verified);
        if (start && !drained) cancel();
        try {
          if (cancellation) await cancellation;
        } catch {
          /* assessed below; never pretend drained */
        }
        for (const input of inputs) input.bytes.fill(0);
        inputs.length = 0;
        if (beginAttempted && !drained) {
          retainHold = true;
          context.uncertain();
        }
      }
    });
  } finally {
    if (!retainHold) hold.release();
  }
}
