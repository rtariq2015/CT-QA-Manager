import { lastRefreshResult } from "@/lib/qa-refresh-summary";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { newSource, newUnit } from "@/lib/qa-identity";
import { DEFAULT, normalizeConfig, SETTINGS_KEY, type UnitConfig } from "@/lib/qa-settings";
import { pauseImports, resumeImports } from "@/lib/qa-import-gate";
import { getScanHistory } from "@/lib/qa-scan-log";
import { parseSiemensPages } from "@/lib/qa-parser";
import { useFolderReader } from "./useFolderReader";
import { nativeFolderHarness } from "@/test/native-folder-harness";

const state = vi.hoisted(() => ({
  config: null as UnitConfig | null,
  failed: vi.fn(),
  keepIssues: vi.fn(),
  imported: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { error: state.toastError, success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({
    config: state.config,
    settingsReady: true,
    catalogReadyForScan: true,
    classifyReport: vi.fn(),
    addReport: vi.fn(),
    addFailedImport: state.failed,
    latestReports: () => [],
    storedReport: () => undefined,
    refreshStoredFailures: async () => {},
    keepSourceIssues: state.keepIssues,
  }),
}));
vi.mock("@/lib/qa-pdf", () => ({ importQaPdf: state.imported }));
const require = createRequire(import.meta.url);
const { createFolderScan } = require("../../../electron/folder-scan.cjs");
const { createCatalog, sourceFingerprint } = require("../../../electron/catalog.cjs");
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  state.failed.mockClear();
  state.keepIssues.mockClear();
  state.imported.mockClear();
  state.toastError.mockClear();
  vi.restoreAllMocks();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
it("caller reports an accessible but unverifiable root with the native refusal type", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa01a-root-caller-"));
  try {
    const unit = newUnit("Synthetic Drive", "drive"),
      source = newSource(unit, dir),
      config = normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        sources: [source],
        assignments: {},
      });
    state.config = config;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
    resumeImports(config);
    const native = nativeFolderHarness(config),
      promises: typeof import("node:fs/promises") = require("node:fs/promises"),
      stat = promises.stat;
    expect(await promises.readdir(dir)).toEqual([]);
    vi.spyOn(promises, "stat").mockImplementation((async (
      ...args: Parameters<typeof promises.stat>
    ) => {
      const file = args[0];
      const value = await stat(...args);
      if (file === fs.realpathSync(dir)) Object.assign(value, { ino: 0 });
      return value;
    }) as typeof promises.stat);
    (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
      startFolderScan: native.start,
      nextFolderBatch: native.next,
      endFolderScan: async (id: string) => native.end(id),
    };
    const { result } = renderHook(() => useFolderReader());
    await act(async () => result.current.connectAll());
    expect(state.imported).not.toHaveBeenCalled();
    expect(state.failed).not.toHaveBeenCalled();
    expect(getScanHistory().at(-1)?.sourceError?.code).toBe("source-unsafe");
    expect(lastRefreshResult()).toMatchObject({ folders: 1, issues: 1, added: 0, reused: 0 });
    expect(state.toastError).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/could not be verified/i),
    );
    expect(state.toastError.mock.calls[0]?.[0]).not.toContain(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
it("names the subfolder it could not read, so that folder's warnings are kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-unread-caller-"));
  try {
    const blocked = path.join(fs.realpathSync(dir), "2026", "June");
    fs.mkdirSync(blocked, { recursive: true });
    fs.writeFileSync(path.join(blocked, "held.pdf"), "%PDF SYNTHETIC HELD");
    const unit = newUnit("Synthetic Drive", "drive"),
      source = newSource(unit, dir),
      config = normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        sources: [source],
        assignments: {},
      });
    state.config = config;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
    resumeImports(config);
    const native = nativeFolderHarness(config),
      promises: typeof import("node:fs/promises") = require("node:fs/promises"),
      readdir = promises.readdir as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(promises, "readdir").mockImplementation((async (...args: unknown[]) => {
      if (args[0] === blocked) throw Object.assign(new Error("SYNTHETIC"), { code: "EACCES" });
      return readdir(...args);
    }) as unknown as typeof promises.readdir);
    (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
      startFolderScan: native.start,
      nextFolderBatch: native.next,
      endFolderScan: async (id: string) => native.end(id),
    };
    const { result } = renderHook(() => useFolderReader());
    await act(async () => result.current.connectAll());
    expect(state.keepIssues).toHaveBeenCalledExactlyOnceWith(source.id, expect.any(Set), [
      path.join("2026", "June"),
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
it.each(["source-unsafe", "archive-integrity"])(
  "caller exposes %s without importing bytes or counting unchanged",
  async (code) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa01a-caller-"));
    try {
      const intake = path.join(dir, "intake"),
        library = path.join(dir, "library");
      fs.mkdirSync(intake);
      fs.mkdirSync(library);
      const source = path.join(intake, "same.pdf"),
        other = path.join(library, "other.pdf"),
        bytes = Buffer.from("%PDF SYNTHETIC OTHER UNIT");
      fs.writeFileSync(other, bytes);
      const unit = newUnit("Synthetic Drive", "drive"),
        sourceRow = newSource(unit, intake);
      const config = normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        sources: [sourceRow],
        assignments: {},
      });
      state.config = config;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
      resumeImports(config);
      const catalog = createCatalog(() => library),
        binding = { sourceId: sourceRow.id, unitId: unit.id, bindingRevision: 1 };
      if (code === "source-unsafe") fs.symlinkSync(other, source);
      else {
        fs.writeFileSync(source, bytes);
        const report = {
          ...parseSiemensPages(
            [{ page: 1, lines: ["Product Name SOMATOM Drive", "2026-12-15 07:05:14"] }],
            "same.pdf",
            1,
          ),
          id: "r42",
        };
        catalog.save({
          reportId: report.id,
          report,
          target: other,
          bytes,
          source: sourceFingerprint(source, fs.statSync(source)),
          binding,
        });
        fs.writeFileSync(other, "");
      }
      const scan = await createFolderScan(intake, (key: string) =>
        catalog.scopedSourceStatus(key, binding),
      );
      const endFolderScan = vi.fn(async () => {});
      (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
        startFolderScan: async () => ({ ok: true, id: "synthetic-lease", total: scan.total }),
        nextFolderBatch: () => scan.next(),
        endFolderScan,
      };
      const { result } = renderHook(() => useFolderReader());
      await act(async () => result.current.connectAll());
      expect(state.imported).not.toHaveBeenCalled();
      expect(state.failed).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          code,
          binding: expect.objectContaining({ unitId: unit.id, relativePath: "same.pdf" }),
        }),
      );
      const summary = getScanHistory().at(-1)!;
      expect(summary.failed).toBe(1);
      expect(lastRefreshResult()).toMatchObject({ folders: 1, issues: 1, unchanged: 0 });
      expect(summary.unchanged ?? 0).toBe(0);
      expect(summary.readErrors[code]).toBe(1);
      expect(endFolderScan).toHaveBeenCalledExactlyOnceWith("synthetic-lease");
      expect(fs.readFileSync(other)).toEqual(
        code === "archive-integrity" ? Buffer.alloc(0) : bytes,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("groups refresh issues by scanner and rechecks only the requested scanner's folders", async () => {
  const a = newUnit("First", "drive"),
    b = newUnit("Second", "drive");
  const sources = [newSource(a, "/first"), newSource(b, "/second"), newSource(a, "/third")];
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [a, b],
    sources,
    identifierMappings: [],
    assignments: {},
  });
  state.config = config;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  resumeImports(config);
  const start = vi.fn(async () => ({
    ok: false,
    error: "Unavailable",
    diagnostic: { code: "folder-access-denied" },
  }));
  (window as unknown as { ctqaDesktop: unknown }).ctqaDesktop = { startFolderScan: start };
  const { requestScannerRefresh } = await import("./settings/connection");
  await act(async () => {
    renderHook(() => useFolderReader(undefined, true));
  });
  expect(lastRefreshResult()).toMatchObject({
    folders: 3,
    issues: 3,
    rows: [
      { name: "First", folders: 2, issues: 2 },
      { name: "Second", folders: 1, issues: 1 },
    ],
  });
  start.mockClear();
  await act(async () => requestScannerRefresh(b.id));
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ unitId: b.id }), false);
  expect(lastRefreshResult()).toMatchObject({
    targeted: true,
    folders: 1,
    rows: [{ name: "Second", issues: 1 }],
  });
});
