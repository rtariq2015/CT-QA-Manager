import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createElement, type ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import * as schemaModule from "../../electron/unit-schema.mjs";
import { buildSettingsJson, normalizeConfig, SETTINGS_KEY } from "./qa-settings";
import { newSource, newUnit } from "./qa-identity";
import {
  persistSettings,
  recoverSettings,
  SETTINGS_JOURNAL,
  type SettingsIO,
} from "./qa-settings-transaction";
import { QaProvider, useQa } from "./qa-store";
import { pauseImports } from "./qa-import-gate";
import { parseSiemensPages } from "./qa-parser";

const require = createRequire(import.meta.url);
const { createSettingsStore } = require("../../electron/settings-store.cjs");
const { createRealFolder } = require("../../electron/real-folder.cjs");
const { createCatalog } = require("../../electron/catalog.cjs");
const main = fs.readFileSync(path.resolve("electron/main.cjs"), "utf8");
const temporary: string[] = [];
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QaProvider, null, children);
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  for (const root of temporary.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function tree(root: string) {
  const out: Record<string, string> = {};
  function walk(at: string) {
    for (const item of fs.readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, item.name);
      out[path.relative(root, file)] = item.isDirectory()
        ? "dir"
        : fs.readFileSync(file).toString("hex");
      if (item.isDirectory()) walk(file);
    }
  }
  walk(root);
  return out;
}
function deferred() {
  let release: () => void = () => {};
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return { promise, release };
}
async function fixture() {
  const root = fs.mkdtempSync(path.join(tmpdir(), "ctqaD-review-"));
  temporary.push(root);
  const app = path.join(root, "app"),
    profile = path.join(root, "profile"),
    base = path.join(root, "base"),
    library = path.join(app, "QA Library"),
    journal = path.join(profile, "setup.json"),
    file = path.join(profile, "Settings.json");
  for (const folder of [app, profile, base]) fs.mkdirSync(folder);
  const before = normalizeConfig({
    schemaVersion: 3,
    units: [],
    sources: [],
    identifierMappings: [],
    assignments: {},
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
  const catalog = createCatalog(() => library);
  // Execute the actual native validation callback, including report assignment/evidence checks.
  const chunk = main
    .slice(
      main.indexOf('const settingsStore = require("./settings-store.cjs")'),
      main.indexOf('handleAppMessage("ctqa:readSettings"'),
    )
    .replace('await import("./unit-schema.mjs")', "schemaModule");
  const native = new Function(
    "require",
    "settingsPath",
    "catalog",
    "APP_URL",
    "schemaModule",
    "realFolder",
    "app",
    "desktopSqlite",
    chunk + "\nreturn settingsStore;",
  )(
    () => ({ createSettingsStore }),
    () => file,
    catalog,
    "ctqa://app/",
    schemaModule,
    createRealFolder(),
    { isPackaged: false },
    undefined, // Keep this legacy recovery fixture file-backed.
  );
  await native.write(buildSettingsJson(before), null);
  const unit = newUnit("New Xcite", "xcite"),
    source = newSource(unit, path.join(base, unit.archiveRoot)),
    target = normalizeConfig({ ...before, units: [unit], sources: [source] });
  const state = new Map<string, string>([
    [SETTINGS_KEY, JSON.stringify(before)],
    ["qa-filings", '{"r42":"Monthly","__proto__":"Other"}'],
  ]);
  const io: SettingsIO = {
    get: (key) => state.get(key) ?? null,
    set: (key, value) => {
      state.set(key, value);
    },
    remove: (key) => {
      state.delete(key);
    },
    readNative: async () => native.read(),
    writeNative: (next, expected) => native.write(next, expected),
  };
  return { root, library, before, catalog, native, unit, io, state };
}
it("an interrupted settings save is rolled back at the next start", async () => {
  const f = await fixture(),
    native = f.native.read(),
    before = tree(f.root);
  f.state.set("qa-filings", '{"r42":"Other"}');
  f.state.set(
    SETTINGS_JOURNAL,
    JSON.stringify({
      version: 2,
      pre: {
        settings: JSON.stringify(f.before),
        filings: '{"r42":"Monthly","__proto__":"Other"}',
        native,
      },
      written: native,
    }),
  );
  await recoverSettings(f.io);
  expect(f.io.get("qa-filings")).toBe('{"r42":"Monthly","__proto__":"Other"}');
  expect(f.io.get(SETTINGS_JOURNAL)).toBeNull();
  expect(tree(f.root)).toEqual(before);
});
function lifecycle() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const gate = deferred(),
    binding = vi.fn(async () => {
      await gate.promise;
    });
  const open = vi.fn(async (_source: unknown, action: (folder: string) => Promise<unknown>) => ({
    ok: true,
    ...((await action("/synthetic/not-read")) as object),
  }));
  const scan = vi.fn(async () => ({ total: 0 }));
  const code = main.slice(
    main.indexOf("const folderScans = new Map();"),
    main.indexOf("// Backup copies of every PDF read"),
  );
  const api = new Function(
    "handleAppMessage",
    "bindingConfig",
    "sourceBinding",
    "folderFailure",
    "openSourceFolder",
    "createFolderScan",
    "catalog",
    "randomUUID",
    "localRefresh",
    code + "\nreturn {folderScans, captureRequester, invalidateRequester};",
  )(
    (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn),
    binding,
    () => ({}),
    () => ({ ok: false }),
    open,
    scan,
    { scopedSourceStatus: () => ({ state: "unseen" }) },
    () => "synthetic-lease",
    { dispose() {} },
  );
  const listeners = new Map<string, (...args: unknown[]) => void>(),
    frame = {},
    sender = {
      mainFrame: frame,
      on: (name: string, fn: (...args: unknown[]) => void) => listeners.set(name, fn),
    },
    event = { sender, senderFrame: frame };
  const win = { webContents: sender, loadURL: async () => {} };
  const start = main.indexOf("  const clearFolderScan =");
  const end = main.indexOf("  mainWindow = win;", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const body = main.slice(start, end);
  new Function(
    "win",
    "invalidateRequester",
    "APP_URL",
    "function attach(){\n" + body + "\n}\nattach();",
  )(win, api.invalidateRequester, "ctqa://app/");
  return { ...api, handlers, gate, frame, sender, event, listeners, open, scan };
}
it.each(["destroyed", "did-start-navigation"])(
  "deferred scan binding cannot insert a lease after %s, including reused same frame",
  async (eventName) => {
    const f = lifecycle(),
      pending = f.handlers.get("ctqa:startFolderScan")!(f.event, {});
    try {
      f.listeners.get(eventName)!({ isMainFrame: true, isSameDocument: false });
      expect(f.folderScans.size).toBe(0);
    } finally {
      f.gate.release();
    }
    await expect(pending).rejects.toThrow(/requester changed/);
    expect(f.folderScans.size).toBe(0);
    expect(f.open).not.toHaveBeenCalled();
    expect(f.scan).not.toHaveBeenCalled();
    expect(await f.handlers.get("ctqa:startFolderScan")!({ ...f.event }, {})).toMatchObject({
      ok: true,
      id: "synthetic-lease",
    });
    f.handlers.get("ctqa:endFolderScan")!(f.event, "synthetic-lease");
    expect(f.folderScans.size).toBe(0);
  },
);
it("an assignment that contradicts the printed model is refused before any file changes", async () => {
  const f = await fixture(),
    old = newUnit("Drive", "drive"),
    baseline = normalizeConfig({ ...f.before, units: [old] });
  await f.native.write(buildSettingsJson(baseline), f.native.read());
  fs.mkdirSync(f.library);
  const report = {
    ...parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM Drive",
            "Serial Number: 000-A",
            "2026-12-15 07:05:14",
            "Quality Daily Noise",
            "Test Results NOT OK",
          ],
        },
      ],
      "retained.pdf",
      1,
    ),
    id: "r42",
  };
  const bytes = Buffer.from("synthetic preserved archive bytes"),
    archived = path.join(f.library, "retained.pdf");
  fs.writeFileSync(archived, bytes);
  f.catalog.save({ reportId: report.id, report, target: archived, bytes });
  const target = normalizeConfig({
      ...baseline,
      units: [old, f.unit],
      assignments: { r42: { unitId: f.unit.id, model: "xcite", basis: "operator" } },
    }),
    before = tree(f.root),
    local = [...f.state];
  await expect(f.native.write(buildSettingsJson(target), f.native.read())).rejects.toThrow(
    /printed model/,
  );
  expect(tree(f.root)).toEqual(before);
  expect([...f.state]).toEqual(local);
  expect(createHash("sha256").update(fs.readFileSync(archived)).digest("hex")).toBe(
    createHash("sha256").update(bytes).digest("hex"),
  );
  expect(report.printedStatus).toBe("NOT OK");
});
