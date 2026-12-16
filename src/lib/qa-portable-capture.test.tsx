import { REPORT_PARSER_REVISION } from "./qa-parser-upgrade";
import { createSetupDraft, editSetupIdentifier } from "./qa-setup";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, webcrypto } from "node:crypto";
import "pdfjs-dist/legacy/build/pdf.mjs";
import { nativeCaptureHarness } from "@/test/native-capture-harness";
import { syntheticPdf } from "@/test/synthetic-pdf";
import { QaProvider, useQa } from "./qa-store";
import { DEFAULT, SETTINGS_KEY, normalizeConfig, buildSettingsJson } from "./qa-settings";
import { newSource, newUnit, identityReport } from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
import { importsReady, pauseImports } from "./qa-import-gate";
import { qaWritesHeld } from "./qa-write-barrier";
import { adaptDesktopBridge } from "./qa-desktop";
import { writePortableZip, readPortableZip } from "./qa-portable-zip";
import {
  portableSnapshotStatus,
  readSnapshotPayload,
  disposePortableSnapshot,
  planPortableRestore,
  type VerifiedPortableSnapshot,
} from "./qa-portable-snapshot";
const require = createRequire(import.meta.url),
  fsp: typeof import("node:fs/promises") = require("node:fs/promises");
vi.mock("./qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
}
// Give the complete async native/preload/renderer pipeline a controlled event-loop turn.
// The owned read gate stays closed throughout; this is not an I/O timing assertion.
const settleCapturePipeline = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("NETWORK_FORBIDDEN");
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
function tree(root: string) {
  const rows: Record<string, string> = {};
  function visit(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(p);
      else if (entry.isFile()) rows[path.relative(root, p)] = hash(fs.readFileSync(p));
    }
  }
  visit(root);
  return rows;
}
async function fixture(options: { invalidPdf?: boolean; hidden?: boolean; inbox?: boolean } = {}) {
  const h = nativeCaptureHarness();
  const units = [
    newUnit("Same Drive", "drive", "", { location: "Bay" }),
    newUnit("Same Drive", "drive", "", { location: "Bay" }),
  ];
  const sources = units.map((u, i) => newSource(u, path.join(h.root, "intake-" + i)));
  for (const s of sources) fs.mkdirSync(s.path);
  let config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    identifierMappings: [],
    units,
    sources: sources.map((s) => ({
      ...s,
      user: "SYNTHETIC_ACCOUNT_PRIVATE",
      credentialTarget: "SYNTHETIC_TARGET_PRIVATE",
    })),
    assignments: {},
  });
  for (const [i, unit] of units.entries())
    config = normalizeConfig(
      editSetupIdentifier(createSetupDraft(config), unit.id, "serial", i ? "00456" : "00123").value,
    );
  await h.call("ctqa:compareSettings", null, buildSettingsJson(config));
  const reports = config.units.map((unit, i) => {
    const lines = [
      "Product Name SOMATOM Drive",
      "Software Version syngo CT VB30A",
      `Serial Number ${i ? "00456" : "00123"}`,
      `2026-12-${15 + i} 07:05:14`,
      "1. Quality IEC Constancy Noise NOT OK....1",
      "1. Quality IEC Constancy Noise",
      "Test: Body mode",
      "Voltage 120 kV",
      "Results for System A",
      "Slice 1 3.8 HU",
      "Tolerance 2.5 ... 4.4 HU",
    ];
    const bytes =
      options.invalidPdf && i === 0
        ? new TextEncoder().encode("%PDF-1.4\nBROKEN\n%%EOF\n")
        : syntheticPdf(lines);
    const binding = {
      sourceId: config.sources[i]!.id!,
      unitId: unit.id,
      bindingRevision: config.sources[i]!.bindingRevision!,
    };
    const report = identityReport(
      {
        ...parseSiemensPages([{ page: 1, lines }], "same.pdf", 1),
        parserRevision: REPORT_PARSER_REVISION,
      },
      hash(bytes),
      config,
      binding,
    );
    const relative = path.join(unit.archiveRoot, "2026", "12", "Daily_QA", "same.pdf"),
      file = path.join(h.native.libraryRoot(), relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    h.native.catalog.save({
      reportId: report.id,
      report,
      target: file,
      bytes,
      source: hash("synthetic source" + i) + ":" + hash(bytes),
      binding: { ...binding, relativePath: "same.pdf" },
    });
    return { report, bytes, file };
  });
  if (options.hidden || options.inbox) {
    const item = h.native.inboxStore.save("bad.pdf", "invalid-pdf", new Uint8Array([1, 2, 3]))!;
    if (options.hidden) h.native.inboxStore.review(item.id, item.inboxToken);
  }
  (window as unknown as { ctqaDesktop: unknown }).ctqaDesktop = h.rawBridge;
  const hook = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
  return {
    ...hook,
    h,
    reports,
    async close() {
      hook.unmount();
      await h.native.shutdownCapture();
      h.cleanup();
    },
  };
}
it("actual provider/main/engine produce a private complete R1A graph preserving physical identities, history, hidden Inbox and bytes", async () => {
  const f = await fixture({ hidden: true });
  let snapshot: VerifiedPortableSnapshot | undefined;
  let archive: Awaited<ReturnType<typeof writePortableZip>> | undefined,
    zipSnapshot: VerifiedPortableSnapshot | undefined;
  try {
    await act(async () => {
      expect(await f.result.current.file(f.reports[0]!.report.id, "Monthly")).toBe(true);
    });
    const before = tree(f.h.root),
      settings = localStorage.getItem(SETTINGS_KEY),
      filings = localStorage.getItem("qa-filings"),
      history = structuredClone(f.result.current.history);
    await act(async () => {
      snapshot = await f.result.current.capturePortableSnapshot();
    });
    expect(portableSnapshotStatus(snapshot!)).toEqual({ completeness: "complete", blockers: [] });
    expect(snapshot!.manifest.catalog.map((c) => c.record.report.id).sort()).toEqual(
      f.reports.map((r) => r.report.id).sort(),
    );
    expect(new Set(snapshot!.manifest.catalog.map((c) => c.destination?.split("/")[0])).size).toBe(
      2,
    );
    expect(snapshot!.manifest.inbox).toHaveLength(1);
    expect(snapshot!.manifest.inbox[0]!.acknowledgement).toBe("sidecar");
    expect(snapshot!.manifest.history.coverage).toBe("current-session-only");
    expect(snapshot!.manifest.history.entries).toEqual(history);
    archive = await writePortableZip(snapshot!);
    zipSnapshot = await readPortableZip(archive.bytes);
    expect(zipSnapshot.manifest).toEqual(snapshot!.manifest);
    for (const member of snapshot!.manifest.members)
      expect(readSnapshotPayload(zipSnapshot, member.name)).toEqual(
        readSnapshotPayload(snapshot!, member.name),
      );
    for (const row of snapshot!.manifest.catalog) {
      const original = f.reports.find((r) => r.report.id === row.record.report.id)!;
      expect(Array.from(readSnapshotPayload(snapshot!, row.payload))).toEqual(
        Array.from(original.bytes),
      );
      expect(row.record.report.printedStatus).toBe("NOT OK");
      expect(row.record.report.measurements).toEqual(original.report.measurements);
    }
    expect(JSON.stringify(snapshot!.manifest)).not.toContain("SYNTHETIC_ACCOUNT_PRIVATE");
    expect(JSON.stringify(snapshot!.manifest)).not.toContain("SYNTHETIC_TARGET_PRIVATE");
    expect(
      planPortableRestore(snapshot!, JSON.stringify({ settings: null, reports: [], members: [] })),
    ).toMatchObject({ eligible: true, restored: false, permissionsGranted: false });
    expect(tree(f.h.root)).toEqual(before);
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(settings);
    expect(localStorage.getItem("qa-filings")).toBe(filings);
    expect(f.result.current.history).toEqual(history);
    expect(importsReady()).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    if (zipSnapshot) disposePortableSnapshot(zipSnapshot);
    if (archive) disposePortableSnapshot(archive.snapshot);
    if (snapshot) disposePortableSnapshot(snapshot);
    await f.close();
  }
});
it("native capture envelope cannot be used as an arbitrary path or cross-requester capability", async () => {
  const f = await fixture();
  try {
    const begin = await f.h.bridge.beginCapture!();
    await expect(
      f.h.bridge.readCaptureMember!(begin.token, begin.epoch, "../../private"),
    ).rejects.toMatchObject({ nativeDrained: true });
    const fresh = await f.h.bridge.beginCapture!();
    f.h.revoke();
    await expect(
      f.h.bridge.readCaptureMember!(fresh.token, fresh.epoch, fresh.members[0]!.id),
    ).rejects.toThrow(/CAPTURE_/);
  } finally {
    await f.close();
  }
});
it.each(["extra", "wrong-version", "false-drained", "accessor", "transport"])(
  "actual preload refuses %s envelope without granting drained authority",
  async (kind) => {
    const h = nativeCaptureHarness();
    try {
      let getters = 0;
      const bridge = h.makeBridge(async () => {
        if (kind === "transport") throw Error("Synthetic transport loss");
        if (kind === "accessor")
          return Object.defineProperty(
            { version: 1, nativeDrained: true, code: "CAPTURE_FAILED" },
            "ok",
            {
              enumerable: true,
              get() {
                getters++;
                return false;
              },
            },
          );
        return kind === "extra"
          ? { version: 1, ok: false, nativeDrained: true, code: "CAPTURE_FAILED", extra: true }
          : kind === "wrong-version"
            ? { version: 2, ok: false, nativeDrained: true, code: "CAPTURE_FAILED" }
            : { version: 1, ok: true, nativeDrained: true, value: {} };
      });
      const error = await bridge.beginCapture!().then(
        () => undefined,
        (error) => error,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error.nativeDrained).not.toBe(true);
      expect(getters).toBe(0);
    } finally {
      await h.native.shutdownCapture();
      h.cleanup();
    }
  },
);
it("copied plain envelopes preserve drained failures and method receivers, never Error tags", async () => {
  const f = await fixture();
  try {
    const raw = f.h.makeRawBridge(async () => ({
      version: 1,
      ok: false,
      nativeDrained: true,
      code: "CAPTURE_FAILED",
    }));
    const envelope = await raw.beginCapture!();
    expect(envelope).toEqual({
      version: 1,
      ok: false,
      nativeDrained: true,
      code: "CAPTURE_FAILED",
    });
    expect(Object.isFrozen(envelope)).toBe(true);
    const facade = adaptDesktopBridge(raw);
    expect(Object.keys(facade).sort()).toEqual(Object.keys(raw).sort());
    for (const key of Object.keys(raw)) expect(typeof Reflect.get(facade, key)).toBe("function");
    // Optional capture methods stay absent; supplied methods are adapted, never invented.
    const partial = { ...raw };
    delete partial.readCaptureMember;
    delete partial.finishCapture;
    delete partial.cancelCapture;
    const optional = adaptDesktopBridge(partial);
    expect(typeof optional.beginCapture).toBe("function");
    expect(optional.readCaptureMember).toBeUndefined();
    expect(optional.finishCapture).toBeUndefined();
    expect(optional.cancelCapture).toBeUndefined();
    await expect(adaptDesktopBridge(raw).beginCapture!()).rejects.toMatchObject({
      nativeDrained: true,
    });
    const copiedError = f.h.makeRawBridge(async () => {
      throw Object.assign(Error("CAPTURE_FAILED"), { nativeDrained: true });
    });
    await expect(adaptDesktopBridge(copiedError).beginCapture!()).rejects.not.toHaveProperty(
      "nativeDrained",
    );
    const receiver = {
      ...raw,
      readSettings: async function () {
        return this === receiver ? null : "wrong receiver";
      },
    };
    expect(await adaptDesktopBridge(receiver).readSettings()).toBeNull();
    // Actual main drains a failed begin when a current folder scan lease blocks admission.
    const scan = await f.h.bridge.startFolderScan(f.result.current.config.sources[0]!);
    if (!scan.ok) throw Error("Synthetic scan lease unavailable");
    try {
      const before = tree(f.h.root);
      await expect(f.result.current.capturePortableSnapshot()).rejects.toThrow(/CAPTURE_/);
      expect(qaWritesHeld()).toBe(false);
      expect(importsReady()).toBe(true);
      expect(f.result.current.startupError).toBeFalsy();
      expect(tree(f.h.root)).toEqual(before);
    } finally {
      await f.h.bridge.endFolderScan(scan.id);
    }
    const snapshot = await f.result.current.capturePortableSnapshot();
    expect(portableSnapshotStatus(snapshot)).toEqual({ completeness: "complete", blockers: [] });
    disposePortableSnapshot(snapshot);
  } finally {
    await f.close();
  }
});
it("dismissed session-only failure stays retained and refuses complete capture", async () => {
  const f = await fixture();
  try {
    const failure = {
      id: "session-only",
      fileName: "synthetic.pdf",
      code: "invalid-pdf" as const,
      at: "2026-12-16T00:00:00Z",
      archived: false,
    };
    act(() => f.result.current.addFailedImport(failure));
    await act(async () => {
      await f.result.current.markFailedImportReviewed(failure);
    });
    expect(f.result.current.failedImports).toEqual([]);
    const before = tree(f.h.root),
      config = localStorage.getItem(SETTINGS_KEY);
    await expect(f.result.current.capturePortableSnapshot()).rejects.toThrow(
      "CAPTURE_REVIEWED_UNVERIFIED",
    );
    act(() => f.result.current.addFailedImport(failure));
    expect(f.result.current.failedImports).toEqual([]); // reviewed key was not cleared/salvaged
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(config);
    expect(tree(f.h.root)).toEqual(before);
    expect(qaWritesHeld()).toBe(false);
    expect(importsReady()).toBe(true);
  } finally {
    await f.close();
  }
});
it.each(["exact-ack", "changed-artifact", "failed-ack"])(
  "every local reviewed key requires current native evidence: %s",
  async (kind) => {
    const f = await fixture({ inbox: true });
    let snapshot: VerifiedPortableSnapshot | undefined;
    try {
      await waitFor(() => expect(f.result.current.failedImports).toHaveLength(1));
      const failure = structuredClone(f.result.current.failedImports[0]!);
      if (kind === "failed-ack") {
        const spy = vi
          .spyOn(f.h.bridge, "reviewFailedImport")
          .mockRejectedValueOnce(Error("Synthetic acknowledgement failure"));
        await act(async () => {
          await expect(f.result.current.markFailedImportReviewed(failure)).rejects.toThrow();
        });
        spy.mockRestore();
        expect(f.result.current.failedImports).toEqual([failure]);
      } else {
        await act(async () => {
          await f.result.current.markFailedImportReviewed(failure);
        });
        expect(f.result.current.failedImports).toEqual([]);
      }
      if (kind === "changed-artifact") {
        // Replace only synthetic metadata, then create a genuinely current native acknowledgement.
        // Local reviewed key still binds the earlier token; native inventory itself is valid.
        const inbox = path.join(f.h.native.libraryRoot(), "Review Inbox");
        const file = path.join(inbox, failure.id + ".json");
        const metadata = JSON.parse(fs.readFileSync(file, "utf8"));
        metadata.fileName = "changed.pdf";
        fs.writeFileSync(file, JSON.stringify(metadata));
        const ackDir = path.join(inbox, ".recovery-acks");
        const oldAck = hash(JSON.stringify([failure.id, failure.inboxToken])) + ".json";
        fs.unlinkSync(path.join(ackDir, oldAck));
        const current = f.h.native.inboxStore.list() as (typeof failure)[];
        expect(current).toHaveLength(1);
        expect(current[0]!.inboxToken).not.toBe(failure.inboxToken);
        f.h.native.inboxStore.review(current[0]!.id, current[0]!.inboxToken);
      }
      const before = tree(f.h.root),
        reports = structuredClone(f.result.current.reports),
        filings = localStorage.getItem("qa-filings");
      if (kind === "changed-artifact") {
        await expect(f.result.current.capturePortableSnapshot()).rejects.toThrow(
          "CAPTURE_REVIEWED_UNVERIFIED",
        );
        expect(f.result.current.failedImports).toEqual([]);
      } else {
        snapshot = await f.result.current.capturePortableSnapshot();
        expect(portableSnapshotStatus(snapshot)).toEqual({
          completeness: "complete",
          blockers: [],
        });
        expect(snapshot.manifest.inbox).toHaveLength(1);
        expect(snapshot.manifest.inbox[0]!.acknowledgement).toBe(
          kind === "exact-ack" ? "sidecar" : "none",
        );
      }
      expect(f.result.current.reports).toEqual(reports);
      expect(localStorage.getItem("qa-filings")).toBe(filings);
      expect(tree(f.h.root)).toEqual(before);
      expect(qaWritesHeld()).toBe(false);
    } finally {
      if (snapshot) disposePortableSnapshot(snapshot);
      await f.close();
    }
  },
);
it("controlled settlement detects a deliberately early terminal acknowledgement missed by one microtask", async () => {
  const h = nativeCaptureHarness();
  try {
    let acknowledged = false;
    // Deliberately faulty terminal transport, through actual preload and copying adapter.
    const bridge = h.makeBridge(async () => ({
      version: 1,
      ok: true,
      nativeDrained: true,
      value: { cancelled: true },
    }));
    const early = bridge.cancelCapture!("synthetic", 1).then(() => {
      acknowledged = true;
    });
    await Promise.resolve();
    expect(acknowledged).toBe(false); // old weak observation cannot discriminate this bug
    await settleCapturePipeline();
    expect(acknowledged).toBe(true); // a pending-ack assertion now detects the counterexample
    await early;
  } finally {
    await h.native.shutdownCapture();
    h.cleanup();
  }
});
it.each(["generation", "raw-filings", "raw-settings", "catalog-membership"])(
  "changes during native-finish/local-seal gap refuse %s without snapshot publication",
  async (kind) => {
    const f = await fixture(),
      gate = deferred(),
      entered = deferred();
    let running: Promise<unknown> | undefined;
    try {
      const finish = f.h.bridge.finishCapture!.bind(f.h.bridge);
      vi.spyOn(f.h.bridge, "finishCapture").mockImplementation(async (...args) => {
        const result = await finish(...args);
        entered.release();
        await gate.promise;
        return result;
      });
      const original = tree(f.h.root);
      running = f.result.current.capturePortableSnapshot().then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      await entered.promise;
      if (kind === "generation")
        act(() => {
          f.result.current.addReport({ ...f.reports[0]!.report });
        });
      if (kind === "raw-filings")
        localStorage.setItem("qa-filings", JSON.stringify({ orphan: "Daily" }));
      if (kind === "raw-settings") {
        const value = JSON.parse(localStorage.getItem(SETTINGS_KEY)!);
        value.dueDay = 27;
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(value));
      }
      if (kind === "catalog-membership")
        act(() => {
          f.result.current.addReport({ ...f.reports[0]!.report, id: "unarchived-late" });
        });
      gate.release();
      expect(await running).toMatchObject({
        error: expect.objectContaining({ message: "CAPTURE_LOCAL_CHANGED" }),
      });
      expect(tree(f.h.root)).toEqual(original);
    } finally {
      gate.release();
      await running;
      await f.close();
    }
  },
);
it.each(["orphan-filing", "unarchived-report", "session-failure", "bad-PDF"])(
  "unsupported %s state cannot produce a verified complete snapshot",
  async (kind) => {
    const f = await fixture({ invalidPdf: kind === "bad-PDF" });
    try {
      if (kind === "orphan-filing")
        await act(async () => {
          await f.result.current.restoreFilings({ orphan: "Monthly" });
        });
      if (kind === "unarchived-report")
        act(() => {
          f.result.current.addReport({ ...f.reports[0]!.report, id: "session-only" });
        });
      if (kind === "session-failure")
        act(() => {
          f.result.current.addFailedImport({
            id: "session",
            fileName: "synthetic.pdf",
            code: "invalid-pdf",
            at: "2026-12-16T00:00:00Z",
            archived: false,
          });
        });
      const before = tree(f.h.root);
      await expect(f.result.current.capturePortableSnapshot()).rejects.toThrow(/CAPTURE_/);
      expect(tree(f.h.root)).toEqual(before);
      const held = await f.h.barrier.reserve();
      held.release();
      expect(qaWritesHeld()).toBe(false);
    } finally {
      await f.close();
    }
  },
);
it("while capture owns both authorities, participating writers refuse and deferred cancellation waits real native handle cleanup", async () => {
  const f = await fixture(),
    gate = deferred(),
    entered = deferred();
  let running: Promise<unknown> | undefined;
  try {
    const begin = f.h.bridge.beginCapture!.bind(f.h.bridge);
    let captureStarted = false;
    vi.spyOn(f.h.bridge, "beginCapture").mockImplementation(async () => {
      const result = await begin();
      captureStarted = true;
      return result;
    });
    const open = fsp.open;
    vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args);
      if (captureStarted && String(args[0]) === f.reports[0]!.file) {
        const read = handle.read.bind(handle);
        handle.read = (async (...a: unknown[]) => {
          entered.release();
          await gate.promise;
          return (read as (...a: unknown[]) => unknown)(...a);
        }) as typeof handle.read;
      }
      return handle;
    });
    const abort = new AbortController(),
      before = tree(f.h.root);
    running = f.result.current.capturePortableSnapshot({ signal: abort.signal }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await entered.promise;
    await expect(f.result.current.file(f.reports[0]!.report.id, "Monthly")).rejects.toThrow(
      "WRITE_BUSY",
    );
    await expect(
      f.result.current.saveConfig({ ...f.result.current.config, dueDay: 25 }),
    ).rejects.toThrow("WRITE_BUSY");
    await expect(f.h.bridge.compareSettings!(null, null)).rejects.toThrow("WRITE_BUSY");
    abort.abort();
    let settled = false;
    void running.then(() => {
      settled = true;
    });
    await settleCapturePipeline();
    expect(settled).toBe(false);
    expect(f.h.captureActivity.readStarted - f.h.captureActivity.readSettled).toBe(1);
    expect(f.h.captureActivity.cancelStarted - f.h.captureActivity.cancelSettled).toBe(1);
    expect(qaWritesHeld()).toBe(true);
    await expect(f.h.bridge.compareSettings!(null, null)).rejects.toThrow("WRITE_BUSY");
    await expect(f.result.current.file(f.reports[0]!.report.id, "Monthly")).rejects.toThrow(
      "WRITE_BUSY",
    );
    gate.release();
    expect(await running).toMatchObject({ error: expect.any(Error) });
    expect(qaWritesHeld()).toBe(false);
    expect(tree(f.h.root)).toEqual(before);
    expect(importsReady()).toBe(true);
  } finally {
    gate.release();
    await running;
    vi.restoreAllMocks();
    await f.close();
  }
});

it("actual main never tags cancellation drained before deferred read settles", async () => {
  const f = await fixture(),
    gate = deferred(),
    entered = deferred();
  let reading: Promise<unknown> | undefined, cancelling: Promise<unknown> | undefined;
  try {
    const begin = await f.h.bridge.beginCapture!(),
      expectedName = path
        .relative(f.h.native.libraryRoot(), f.reports[0]!.file)
        .split(path.sep)
        .join("/"),
      member = begin.members.find((m) => m.kind === "report-pdf" && m.name === expectedName),
      open = fsp.open;
    if (!member) throw new Error("Synthetic selected native member is missing");
    vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args);
      if (String(args[0]) === f.reports[0]!.file) {
        const read = handle.read.bind(handle);
        handle.read = (async (...a: unknown[]) => {
          entered.release();
          await gate.promise;
          return (read as (...a: unknown[]) => unknown)(...a);
        }) as typeof handle.read;
      }
      return handle;
    });
    reading = f.h.call("ctqa:readCaptureMember", begin.token, begin.epoch, member.id);
    await Promise.race([
      entered.promise,
      reading.then(() => {
        throw new Error("Selected synthetic native read completed without entering its gate");
      }),
    ]);
    cancelling = f.h.call("ctqa:cancelCapture", begin.token, begin.epoch);
    let ended = false;
    void cancelling.then(() => {
      ended = true;
    });
    await settleCapturePipeline();
    expect(ended).toBe(false);
    expect(f.h.captureActivity.readStarted - f.h.captureActivity.readSettled).toBe(1);
    expect(f.h.captureActivity.cancelStarted - f.h.captureActivity.cancelSettled).toBe(1);
    await expect(f.h.bridge.compareSettings!(null, null)).rejects.toThrow("WRITE_BUSY");
    gate.release();
    expect(await cancelling).toMatchObject({
      version: 1,
      ok: true,
      nativeDrained: true,
      value: { cancelled: true },
    });
    expect(await reading).toMatchObject({ version: 1, ok: false, nativeDrained: true });
  } finally {
    gate.release();
    await reading;
    await cancelling;
    vi.restoreAllMocks();
    await f.close();
  }
});
// Last: simulate a new page/module lifecycle after deliberately uncertain transport.
// The old page's hold is intentionally not released or mistaken for global exclusion.
it("uncertain transport discards output and pauses locally before rejection; a fresh lifecycle can recover", async () => {
  const f = await fixture();
  let freshUnmount: (() => void) | undefined;
  try {
    const before = tree(f.h.root),
      filings = localStorage.getItem("qa-filings");
    const uncertain = f.h.makeRawBridge(async (name, ...args) => {
      const value = await f.h.call(name, ...args);
      if (name === "ctqa:readCaptureMember")
        return { version: 2, ok: false, nativeDrained: true, code: "CAPTURE_FAILED" };
      if (name === "ctqa:cancelCapture") throw Error("Synthetic lost terminal response");
      return value;
    });
    (window as unknown as { ctqaDesktop: unknown }).ctqaDesktop = uncertain;
    let pausedAtFailure = false,
      published = false;
    await act(async () => {
      const outcome = await f.result.current.capturePortableSnapshot().then(
        () => {
          published = true;
          return undefined;
        },
        (error) => {
          pausedAtFailure = !importsReady();
          return error;
        },
      );
      expect(outcome).toBeInstanceOf(Error);
    });
    expect(pausedAtFailure).toBe(true);
    expect(published).toBe(false);
    expect(qaWritesHeld()).toBe(true);
    expect(f.result.current.startupError).toContain("cleanup is uncertain");
    await expect(f.result.current.file(f.reports[0]!.report.id, "Monthly")).rejects.toThrow(
      "WRITE_BUSY",
    );
    await expect(f.result.current.capturePortableSnapshot()).rejects.toThrow("WRITE_BUSY");
    expect(tree(f.h.root)).toEqual(before);
    expect(localStorage.getItem("qa-filings")).toBe(filings);
    f.unmount();
    f.h.revoke();
    await f.h.native.shutdownCapture();
    vi.restoreAllMocks();
    (window as unknown as { ctqaDesktop: unknown }).ctqaDesktop = f.h.rawBridge;
    vi.resetModules();
    const fresh = await import("./qa-store"),
      ownership = await import("./qa-portable-snapshot"),
      freshBarrier = await import("./qa-write-barrier");
    const hook = renderHook(() => fresh.useQa(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <fresh.QaProvider>{children}</fresh.QaProvider>
      ),
    });
    freshUnmount = hook.unmount;
    await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
    let value: VerifiedPortableSnapshot | undefined;
    await act(async () => {
      value = await hook.result.current.capturePortableSnapshot();
    });
    expect(ownership.portableSnapshotStatus(value!)).toEqual({
      completeness: "complete",
      blockers: [],
    });
    ownership.disposePortableSnapshot(value!);
    expect(freshBarrier.qaWritesHeld()).toBe(false);
  } finally {
    freshUnmount?.();
    vi.restoreAllMocks();
    await f.close();
  }
});
