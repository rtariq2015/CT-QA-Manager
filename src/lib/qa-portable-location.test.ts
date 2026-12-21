import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import * as schema from "../../electron/unit-schema.mjs";
import { DEFAULT, normalizeConfig, buildSettingsJson, SETTINGS_KEY } from "./qa-settings";
import { newUnit, newSource } from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
import { QaProvider, useQa } from "./qa-store";
import { FILING_HISTORY_KEY, filingHistoryText } from "./qa-filings";
import { nativeCaptureHarness } from "@/test/native-capture-harness";
import { pauseImports } from "./qa-import-gate";
import type { QaPortableState } from "./qa-desktop";
import { recoverSettings, SETTINGS_JOURNAL } from "./qa-settings-transaction";
const require = createRequire(import.meta.url);
const { createQaState, locations, KEYS } = require("../../electron/portable-location.cjs");
const { createSettingsStore } = require("../../electron/settings-store.cjs");
const { createCatalog } = require("../../electron/catalog.cjs");
const roots: string[] = [];
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const wrapper = ({ children }: { children: ReactNode }) => createElement(QaProvider, { children });
const shutdowns: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const shutdown of shutdowns.splice(0)) await shutdown();
  cleanup();
  vi.restoreAllMocks();
  pauseImports();
  localStorage.clear();
  delete window.ctqaPortableEnabled;
  delete window.ctqaPortableExpected;
  delete window.ctqaPortableRecoveryCommitted;
  delete window.ctqaFlushPortableState;
  delete window.ctqaPrepareShutdown;
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function root() {
  const r = fs.mkdtempSync(path.join(tmpdir(), "ctqa-portable-A-"));
  roots.push(r);
  return r;
}
function tree(dir: string) {
  const result: Record<string, string> = {};
  function visit(p: string) {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const file = path.join(p, e.name);
      if (e.isDirectory()) visit(file);
      else result[path.relative(dir, file)] = hash(fs.readFileSync(file));
    }
  }
  visit(dir);
  return result;
}
function report(unit: ReturnType<typeof newUnit>, id = "__proto__") {
  return {
    ...parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM Drive",
            "Software Version syngo CT VB30A",
            "2026-12-15 07:05:14",
          ],
        },
        {
          page: 2,
          lines: [
            "1. Quality IEC Constancy Noise OK....3",
            "2. Quality IEC Constancy Homogeneity NOT OK....4",
          ],
        },
        {
          page: 3,
          lines: [
            "1. Quality IEC Constancy Noise",
            "Test: Body mode",
            "Voltage 120 kV",
            "Results for System A",
            "Slice 1 3.8 HU",
            "Tolerance 2.5 ... 4.4 HU",
          ],
        },
      ],
      "original.pdf",
      1,
    ),
    id,
    parserRevision: 2,
    identity: {
      state: "assigned" as const,
      unitId: unit.id,
      archiveRoot: unit.archiveRoot,
      printed: [],
    },
  };
}
function installPreload(
  store: ReturnType<typeof createQaState>,
  invoke?: (channel: string, ...args: unknown[]) => Promise<unknown>,
  afterCompare?: () => void,
) {
  const prototype = Storage.prototype,
    original = {
      setItem: prototype.setItem,
      getItem: prototype.getItem,
      removeItem: prototype.removeItem,
      clear: prototype.clear,
    };
  const bridgeWindow = window as unknown as { ctqaDesktop?: unknown };
  const previous = bridgeWindow.ctqaDesktop;
  new Function("require", "process", fs.readFileSync("electron/preload.cjs", "utf8"))(
    (name: string) => {
      if (name !== "electron") throw Error("UNEXPECTED_SYNTHETIC_IMPORT");
      return {
        contextBridge: {
          exposeInMainWorld: (key: string, value: unknown) => {
            Object.defineProperty(window, key, { value, configurable: true, writable: true });
          },
          executeInMainWorld: (script: { func(): void }) => script.func(),
        },
        ipcRenderer: {
          invoke: invoke ?? (() => Promise.reject(Error("NO_PLATFORM_TRANSPORT"))),
          sendSync: (channel: string, ...args: unknown[]) => {
            try {
              const value =
                channel === "ctqa:readQaState"
                  ? store.bootstrap(args[0])
                  : store.compare(args[0], args[1]);
              if (channel === "ctqa:compareQaState") afterCompare?.();
              return { ok: true, value };
            } catch {
              return { ok: false, code: "QA_STATE_IO" };
            }
          },
        },
      };
    },
    { argv: ["--ctqa-portable"] },
  );
  return () => {
    Object.assign(prototype, original);
    delete window.ctqaPortableEnabled;
    delete window.ctqaPortableExpected;
    delete window.ctqaPortableRecoveryCommitted;
    delete window.ctqaFlushPortableState;
    delete window.ctqaPrepareShutdown;
    if (previous) bridgeWindow.ctqaDesktop = previous;
    else delete bridgeWindow.ctqaDesktop;
  };
}

it("migrates a supported whitelist once and a clean copied outer folder reopens identical saved records without input/network reads", async () => {
  const base = root(),
    outer = path.join(base, "original", "CT_QA_Manager"),
    program = path.join(outer, "CT QA Manager");
  fs.mkdirSync(program, { recursive: true });
  const unit = newUnit("Synthetic Drive", "drive"),
    source = newSource(unit, String.raw`\\offline\reports`);
  source.kind = "network";
  source.user = "SYNTHETIC_ACCOUNT";
  source.credentialTarget = "SYNTHETIC_CREDENTIAL";
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [unit],
    sources: [source],
    assignments: {},
    identifierMappings: [],
  });
  const native = path.join(program, "Settings.json");
  fs.writeFileSync(native, schema.toSettingsJson(config));
  const library = path.join(program, "QA Library"),
    pdf = path.join(library, unit.archiveRoot, "2026", "12", "Daily_QA", "original.pdf"),
    bytes = Buffer.from("%PDF-1.4\nsynthetic unchanged bytes\n%%EOF\n");
  fs.mkdirSync(path.dirname(pdf), { recursive: true });
  fs.writeFileSync(pdf, bytes);
  const r = { ...report(unit), contentDigest: hash(bytes) };
  const catalog = createCatalog(() => library);
  catalog.save({ reportId: r.id, report: r, target: pdf, bytes });
  fs.mkdirSync(path.join(outer, "EXCITE SCANNER", "old"), { recursive: true });
  fs.mkdirSync(path.join(outer, "EXCITE SCANNER", "new"), { recursive: true });
  const legacy = {
    values: {
      "qa-settings": JSON.stringify(config),
      "qa-filings": '{"__proto__":"Monthly"}',
      [FILING_HISTORY_KEY]: filingHistoryText([
        { id: r.id, type: "Monthly", previous: undefined, at: 1 },
      ]),
      "qa-theme": "dark",
    },
    journalPending: false,
    cacheKey: null,
  };
  const original = JSON.stringify(legacy),
    store = createQaState({
      programRoot: program,
      schema,
      nativeText: () => fs.readFileSync(native, "utf8"),
      hasLibrary: () => true,
    });
  const first = store.bootstrap(legacy) as QaPortableState;
  expect(JSON.stringify(legacy)).toBe(original);
  expect(store.bootstrap(legacy)).toEqual(first);
  const stateText = fs.readFileSync(store.place.file, "utf8");
  expect(stateText).not.toContain("SYNTHETIC_ACCOUNT");
  expect(stateText).not.toContain("SYNTHETIC_CREDENTIAL");
  const machine = path.join(base, "machine");
  fs.mkdirSync(machine);
  const writer = createSettingsStore(
    () => native,
    async () => {},
    { preimageDirectory: () => machine },
  );
  await writer.write(
    schema.toSettingsJson({
      ...config,
      sources: config.sources.map(({ user: _u, credentialTarget: _c, ...s }) => s),
    }),
    fs.readFileSync(native, "utf8"),
  );
  const copied = path.join(base, "new-PC", "CT_QA_Manager");
  fs.mkdirSync(path.dirname(copied), { recursive: true });
  fs.cpSync(outer, copied, { recursive: true });
  const copiedProgram = path.join(copied, "CT QA Manager"),
    before = tree(copied);
  const reopened = createQaState({
    programRoot: copiedProgram,
    schema,
    nativeText: () => fs.readFileSync(path.join(copiedProgram, "Settings.json"), "utf8"),
  });
  const saved = reopened.bootstrap({
    values: { "qa-filings": '{"foreign":"Other"}' },
    journalPending: false,
    cacheKey: first.cacheKey,
  }) as QaPortableState;
  expect(saved.token.rootId).toBe(first.token.rootId);
  expect(saved.cacheKey).not.toBe(first.cacheKey);
  expect(saved.values).toEqual(first.values);
  expect(saved.values["qa-filings"]).toBe('{"__proto__":"Monthly"}');
  expect(locations(copiedProgram).outer).toBe(copied);
  const loaded = createCatalog(() => path.join(copiedProgram, "QA Library")).reports("ctqa://app/");
  expect(loaded[0]).toMatchObject({
    id: r.id,
    printedStatus: "NOT OK",
    measurements: r.measurements,
    identity: r.identity,
  });
  expect(fs.readFileSync(path.join(copiedProgram, path.relative(program, pdf)))).toEqual(bytes);
  expect(tree(copied)).toEqual(before);
  expect(JSON.stringify(legacy)).toBe(original);
});

it("counts a report as saved only while its exact PDF is still in the library", () => {
  const library = root(),
    pdf = path.join(library, "Unit", "original.pdf"),
    bytes = Buffer.from("%PDF-1.4\nsynthetic saved copy\n%%EOF\n"),
    r = { ...report(newUnit("Room 1", "drive")), contentDigest: hash(bytes) };
  fs.mkdirSync(path.dirname(pdf), { recursive: true });
  fs.writeFileSync(pdf, bytes);
  const catalog = createCatalog(() => library);
  expect(catalog.hasSavedCopy(hash(bytes))).toBe(false);
  catalog.save({ reportId: r.id, report: r, target: pdf, bytes });
  expect(catalog.hasSavedCopy(hash(bytes))).toBe(true);
  expect(createCatalog(() => library).hasSavedCopy(hash(bytes))).toBe(true);
  expect(catalog.hasSavedCopy(hash("other bytes"))).toBe(false);
  fs.rmSync(pdf);
  expect(catalog.hasSavedCopy(hash(bytes))).toBe(false);
});

it("pending/conflicting migration and a failed destination write preserve original data instead of initializing empty state", () => {
  const base = root(),
    program = path.join(base, "program");
  fs.mkdirSync(program);
  const config = normalizeConfig({ ...DEFAULT, sources: [] }),
    native = schema.toSettingsJson(config);
  const legacy = {
    values: { "qa-settings": JSON.stringify(config), "qa-filings": '{"r42":"Other"}' },
    journalPending: true,
    cacheKey: null,
  };
  const store = createQaState({ programRoot: program, schema, nativeText: () => native });
  const original = JSON.stringify(legacy);
  expect(() => store.bootstrap(legacy)).toThrow("QA_MIGRATION_RECOVERY_REQUIRED");
  expect(fs.readdirSync(program)).toEqual([]);
  expect(() =>
    store.bootstrap({
      ...legacy,
      journalPending: false,
      values: { ...legacy.values, "qa-settings": JSON.stringify({ ...config, dueDay: 20 }) },
    }),
  ).toThrow("QA_MIGRATION_CONFLICT");
  // Observe the real CommonJS intrinsic used by portable-location, not an ESM namespace.
  const nativeFs = require("node:fs") as typeof import("node:fs");
  const write = vi.spyOn(nativeFs, "writeFileSync").mockImplementationOnce(() => {
    throw Error("SYNTHETIC_DESTINATION_REFUSAL");
  });
  try {
    expect(() => store.bootstrap({ ...legacy, journalPending: false })).toThrow(
      "SYNTHETIC_DESTINATION_REFUSAL",
    );
  } finally {
    write.mockRestore();
  }
  expect(JSON.stringify(legacy)).toBe(original);
  expect(fs.existsSync(store.place.file)).toBe(false);
  expect(() => store.bootstrap({ ...legacy, journalPending: false })).toThrow("QA_STATE_PENDING");
});

it("actual registered native handlers migrate/read/CAS the fixed document and refuse stale state or reservations", async () => {
  const h = nativeCaptureHarness();
  try {
    const config = normalizeConfig({ ...DEFAULT, sources: [] });
    await h.call("ctqa:compareSettings", null, schema.toSettingsJson(config));
    const first = (await h.call("ctqa:readQaState", {
      values: { "qa-settings": JSON.stringify(config), "qa-filings": '{"__proto__":"Other"}' },
      journalPending: false,
      cacheKey: null,
    })) as QaPortableState;
    const next = (await h.call("ctqa:compareQaState", first.token, {
      ...first.values,
      "qa-theme": "dark",
    })) as QaPortableState;
    expect(next.token.revision).toBe(first.token.revision + 1);
    expect(next.values["qa-filings"]).toBe('{"__proto__":"Other"}');
    await expect(h.call("ctqa:compareQaState", first.token, first.values)).rejects.toThrow(
      "QA_STATE_CONFLICT",
    );
    const reservation = await h.barrier.reserve();
    try {
      await expect(h.call("ctqa:compareQaState", next.token, next.values)).rejects.toThrow(
        "WRITE_BUSY",
      );
    } finally {
      reservation.release();
    }
    expect(((await h.call("ctqa:readQaState")) as QaPortableState).token).toEqual(next.token);
    h.frame.url = "https://untrusted.invalid/";
    await expect(h.call("ctqa:readQaState")).rejects.toThrow("app window");
  } finally {
    h.cleanup();
  }
});

it("actual preload and provider persist decisions plus available history through restart and undo without re-reading PDFs", async () => {
  const h = nativeCaptureHarness();
  let restore: (() => void) | undefined;
  try {
    const unit = newUnit("Synthetic Drive", "drive"),
      config = normalizeConfig({
        ...DEFAULT,
        schemaVersion: 3,
        units: [unit],
        sources: [],
        assignments: {},
        identifierMappings: [],
      });
    await h.call("ctqa:compareSettings", null, schema.toSettingsJson(config));
    const r = report(unit),
      bytes = Buffer.from("%PDF-1.4\nsynthetic\n%%EOF\n"),
      pdf = path.join(h.native.libraryRoot(), unit.archiveRoot, "original.pdf");
    fs.mkdirSync(path.dirname(pdf), { recursive: true });
    fs.writeFileSync(pdf, bytes);
    h.native.catalog.save({
      reportId: r.id,
      report: { ...r, contentDigest: hash(bytes) },
      target: pdf,
      bytes,
    });
    const first = (await h.call("ctqa:readQaState", {
      values: { "qa-settings": JSON.stringify(config), "qa-filings": "{}" },
      journalPending: false,
      cacheKey: null,
    })) as QaPortableState;
    const store = createQaState({
      programRoot: h.profile,
      schema,
      nativeText: () => h.native.settingsStore.read(),
    });
    restore = installPreload(store, (channel, ...args) => h.call(channel, ...args));
    const fetch = vi.spyOn(globalThis, "fetch");
    const a = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(a.result.current.catalogReadyForScan).toBe(true));
    await act(async () => {
      expect(await a.result.current.file(r.id, "Monthly")).toBe(true);
    });
    expect(a.result.current.history).toHaveLength(1);
    expect(a.result.current.reports[0]?.printedStatus).toBe("NOT OK");
    const saved = store.read() as QaPortableState;
    expect(JSON.parse(saved.values["qa-filings"]!)).toEqual({ ["__proto__"]: "Monthly" });
    expect(JSON.parse(saved.values[FILING_HISTORY_KEY]!).entries[0].id).toBe(r.id);
    expect(saved.token.rootId).toBe(first.token.rootId);
    a.unmount();
    const b = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(b.result.current.catalogReadyForScan).toBe(true));
    expect(b.result.current.history).toHaveLength(1);
    expect(b.result.current.lastFiling?.id).toBe(r.id);
    await act(async () => {
      expect((await b.result.current.undo())?.id).toBe(r.id);
    });
    expect(b.result.current.history).toEqual([]);
    expect(JSON.parse((store.read() as QaPortableState).values["qa-filings"]!)).toEqual({});
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.readFileSync(pdf)).toEqual(bytes);
    expect(b.result.current.reports[0]?.measurements).toEqual(r.measurements);
    await act(async () => {
      expect(await window.ctqaPrepareShutdown?.()).toBe(true);
    });
    expect(JSON.parse((store.read() as QaPortableState).values["qa-log"]!)).toBeInstanceOf(Array);
    b.unmount();
  } finally {
    cleanup();
    restore?.();
    h.cleanup();
  }
});

it("settings preimages default beside target, optional machine destination, refusal leaves exact target unchanged", async () => {
  const base = root(),
    program = path.join(base, "program"),
    machine = path.join(base, "machine");
  fs.mkdirSync(program);
  fs.mkdirSync(machine);
  const file = path.join(program, "Settings.json"),
    validate = async () => {};
  const ordinary = createSettingsStore(() => file, validate);
  const one = schema.toSettingsJson(normalizeConfig({ ...DEFAULT, sources: [], dueDay: 10 }));
  const two = schema.toSettingsJson(normalizeConfig({ ...DEFAULT, sources: [], dueDay: 11 }));
  const three = schema.toSettingsJson(normalizeConfig({ ...DEFAULT, sources: [], dueDay: 12 }));
  await ordinary.write(one, null);
  expect(fs.readdirSync(program).some((n) => n.startsWith("Settings.preimage."))).toBe(true);
  const moved = createSettingsStore(() => file, validate, { preimageDirectory: () => machine });
  await moved.write(two, one);
  const backup = fs
    .readdirSync(machine)
    .map((n) => JSON.parse(fs.readFileSync(path.join(machine, n), "utf8")));
  expect(backup).toEqual([{ exists: true, text: one }]);
  expect(fs.readFileSync(file, "utf8")).toBe(two);
  const occupied = path.join(base, "not-a-directory");
  fs.writeFileSync(occupied, "sentinel");
  const refused = createSettingsStore(() => file, validate, { preimageDirectory: () => occupied });
  await expect(refused.write(three, two)).rejects.toThrow();
  expect(fs.readFileSync(file, "utf8")).toBe(two);
  expect(fs.readFileSync(occupied, "utf8")).toBe("sentinel");
});

function savedDatabaseState(program: string) {
  const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(path.join(program, "QA State", "ctqa.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT document FROM state WHERE id = 1").get();
    expect(typeof row?.["document"]).toBe("string");
    return JSON.parse(String(row?.["document"]));
  } finally {
    db.close();
  }
}

const NO_PROFILE = { values: {}, journalPending: false, cacheKey: null };
/** Runs the actual main-process startup as a packaged Windows launch, without Electron. */
async function packagedLaunch({
  base = root(),
  snapshot = NO_PROFILE as object,
  response = 1,
  prepare = (_program: string, _profile: string) => {},
} = {}) {
  const program = path.join(base, "CT_QA_Manager", "CT QA Manager"),
    profile = path.join(base, "machine");
  const appDir = path.join(program, "resources", "app"),
    electronDir = path.join(appDir, "electron");
  fs.mkdirSync(electronDir, { recursive: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(path.join(appDir, "dist", "client"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "dist", "client", "index.html"), "synthetic");
  const callbacks = new Map<string, (event?: { preventDefault(): void }) => void>(),
    events: string[] = [];
  const handlers = new Set<string>();
  const quit = vi.fn(),
    error = vi.fn(),
    ask = vi.fn(async (_options: { message: string; detail: string }) => ({ response }));
  const live = new Set<SyntheticWindow>();
  let ready: Promise<unknown> | undefined;
  class SyntheticWindow {
    static getAllWindows() {
      return [...live];
    }
    readonly migration: boolean;
    private url = "";
    webContents = {
      on: () => {},
      setWindowOpenHandler: () => {},
      getURL: () => this.url,
      executeJavaScript: async (code: string) =>
        code.includes("ctqaPortableEnabled === true") || code.includes("ctqaPrepareShutdown")
          ? true
          : snapshot,
    };
    constructor(options: { show?: boolean }) {
      this.migration = options.show === false;
      live.add(this);
      events.push(this.migration ? "migration-created" : "main-created");
    }
    on() {}
    isDestroyed() {
      return !live.has(this);
    }
    async loadURL(url: string) {
      this.url = url;
      events.push(this.migration ? "migration-loaded" : "main-loaded");
    }
    destroy() {
      live.delete(this);
      events.push(this.migration ? "migration-destroyed" : "main-destroyed");
      if (!live.size) callbacks.get("window-all-closed")?.();
    }
  }
  const app = {
    isPackaged: true,
    getPath: () => profile,
    on: (name: string, action: () => void) => callbacks.set(name, action),
    quit,
    whenReady: () => ({
      then: (action: () => Promise<unknown>) => {
        ready = Promise.resolve().then(action);
        return ready;
      },
    }),
  };
  const unavailable = () => {
    throw Error("SYNTHETIC_PLATFORM_BOUNDARY");
  };
  const electron = {
    app,
    BrowserWindow: SyntheticWindow,
    ipcMain: { handle: (name: string) => handlers.add(name), on: () => {} },
    protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
    session: { defaultSession: {}, fromPath: () => ({ protocol: { handle: () => {} } }) },
    dialog: { showErrorBox: error, showOpenDialog: unavailable, showMessageBox: ask },
    shell: { openPath: unavailable },
    safeStorage: { isEncryptionAvailable: unavailable },
  };
  const mainPath = path.resolve("electron/main.cjs"),
    nativeRequire = createRequire(mainPath);
  const requireMain = (name: string) =>
    name === "electron"
      ? electron
      : name === "child_process"
        ? { execFile: unavailable }
        : nativeRequire(name);
  const code = fs
    .readFileSync(mainPath, "utf8")
    .replaceAll('import("./unit-schema.mjs")', "Promise.resolve(schemaModule)");
  prepare(program, profile);
  new Function("require", "__dirname", "process", "schemaModule", code)(
    requireMain,
    electronDir,
    { platform: "win32", execPath: path.join(program, "CT QA Manager.exe") },
    schema,
  );
  expect(ready).toBeDefined();
  // A refusal is reported by the app's own handler, which callers assert through `error`.
  await ready?.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve));
  let closed = false;
  async function shutdown() {
    if (closed) return;
    closed = true;
    const calls = quit.mock.calls.length;
    callbacks.get("before-quit")!({ preventDefault() {} });
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(calls + 1));
    expect(error).not.toHaveBeenCalled();
  }
  if (live.size) shutdowns.push(shutdown);
  return { base, program, profile, callbacks, events, handlers, quit, error, ask, live, shutdown };
}

it("actual packaged first-launch callbacks keep the migration window alive until main exists, then preserve normal last-window quit", async () => {
  const { program, callbacks, events, handlers, quit, error, live, shutdown } =
    await packagedLaunch();
  expect(error).not.toHaveBeenCalled();
  expect(quit).not.toHaveBeenCalled();
  expect(events.indexOf("main-created")).toBeLessThan(events.indexOf("migration-destroyed"));
  expect(events.filter((e) => e === "migration-destroyed")).toHaveLength(1);
  expect(live.size).toBe(1);
  for (const name of ["beginCapture", "readCaptureMember", "finishCapture", "cancelCapture"])
    expect(handlers.has("ctqa:" + name)).toBe(false);
  for (const name of [
    "readQaState",
    "compareQaState",
    "startFolderScan",
    "nextFolderBatch",
    "endFolderScan",
    "listCatalog",
    "saveCopy",
  ])
    expect(handlers.has("ctqa:" + name)).toBe(true);
  expect(typeof callbacks.get("before-quit")).toBe("function");
  expect(fs.existsSync(path.join(program, "QA State", "qa-state.json"))).toBe(false);
  [...live][0]!.destroy();
  expect(quit).toHaveBeenCalledTimes(1);
  await shutdown();
  expect(savedDatabaseState(program).revision).toBe(1);
});

const usedElsewhere = (profile: string) =>
  fs.writeFileSync(
    path.join(profile, "qa-profile-migration.json"),
    JSON.stringify({ version: 1, cacheKey: "a".repeat(64) }),
  );
const earlierSettings = () => JSON.stringify(normalizeConfig({ ...DEFAULT, sources: [] }));
const earlier = () => ({
  values: { "qa-settings": earlierSettings(), "qa-filings": '{"r42":"Monthly"}' },
  journalPending: false,
  cacheKey: null,
});

it.each([
  ["bound to a deleted folder", NO_PROFILE, usedElsewhere],
  [
    "holding an older native journal",
    NO_PROFILE,
    (profile: string) => {
      fs.writeFileSync(path.join(profile, "ctqa-setup-journal.json"), "earlier");
    },
  ],
  ["holding settings from an older version", earlier(), () => {}],
  ["holding an interrupted older save", { ...earlier(), journalPending: true }, () => {}],
])(
  "a fresh copy on a PC with a profile %s asks, then opens empty without importing or claiming that profile",
  async (_name, snapshot, prepareProfile) => {
    let before: Record<string, string> = {};
    const h = await packagedLaunch({
      snapshot,
      response: 0,
      prepare: (_program, profile) => {
        prepareProfile(profile);
        before = tree(profile);
      },
    });
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.ask.mock.calls[0]![0].detail).toContain("Recycle Bin");
    expect(h.error).not.toHaveBeenCalled();
    expect(h.live.size).toBe(1);
    await h.shutdown();
    const saved = savedDatabaseState(h.program);
    expect(Object.keys(saved.values).sort()).toEqual([...KEYS].sort());
    expect(Object.values(saved.values).every((value) => value === null)).toBe(true);
    expect(tree(h.profile)).toEqual(before);
    // Once chosen, the same folder opens normally without asking again.
    const again = await packagedLaunch({ base: h.base, snapshot });
    expect(again.ask).not.toHaveBeenCalled();
    expect(again.error).not.toHaveBeenCalled();
    expect(again.live.size).toBe(1);
    await again.shutdown();
    expect(savedDatabaseState(h.program)).toEqual(saved);
  },
);

it("choosing Close for a fresh copy quits without an error or any new file", async () => {
  let before: Record<string, string> = {};
  const h = await packagedLaunch({
    prepare: (program, profile) => {
      usedElsewhere(profile);
      before = tree(path.dirname(path.dirname(program)));
    },
  });
  expect(h.ask).toHaveBeenCalledTimes(1);
  expect(h.quit).toHaveBeenCalled();
  expect(h.error).not.toHaveBeenCalled();
  expect(h.live.size).toBe(0);
  expect(tree(h.base)).toEqual(before);
});

it.each([
  ["saved PDFs without a readable catalog", "QA Library/Drive/report.pdf", "%PDF-1.4"],
  ["settings that disagree with the profile", "Settings.json", undefined],
  ["an unfinished state file", "QA State/qa-state.pending", "{"],
])(
  "a folder with %s is still refused and never offered an empty start",
  async (_name, file, text) => {
    const h = await packagedLaunch({
      snapshot: earlier(),
      response: 0,
      prepare: (program, profile) => {
        usedElsewhere(profile);
        const target = path.join(program, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(
          target,
          text ?? schema.toSettingsJson(normalizeConfig({ ...DEFAULT, sources: [], dueDay: 20 })),
        );
      },
    });
    expect(h.ask).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.error.mock.calls[0]![1]).toMatch(/Reason: QA_[A-Z_]+\n/);
    expect(h.live.size).toBe(0);
    expect(fs.existsSync(path.join(h.program, "QA State", "qa-state.json"))).toBe(false);
    expect(fs.existsSync(path.join(h.program, "QA State", "ctqa.sqlite"))).toBe(false);
  },
);

const replacedFolder = (program: string, profile: string) => {
  const cache = path.join(profile, "QA Profiles", locations(program).cacheKey);
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, "earlier"), "retained");
};

it("a replaced folder at the same path asks, then sets the deleted folder's private cache aside intact", async () => {
  const closed = await packagedLaunch({ prepare: replacedFolder });
  expect(closed.ask).toHaveBeenCalledTimes(1);
  expect(closed.live.size).toBe(0);
  const profiles = path.join(closed.profile, "QA Profiles"),
    key = locations(closed.program).cacheKey;
  // Close leaves everything in place for a folder restored from the Recycle Bin.
  expect(fs.readdirSync(profiles)).toEqual([key]);
  expect(fs.existsSync(path.join(closed.program, "QA State"))).toBe(false);
  const opened = await packagedLaunch({ base: closed.base, response: 0 });
  expect(opened.error).not.toHaveBeenCalled();
  expect(opened.live.size).toBe(1);
  expect(fs.readdirSync(path.join(profiles, key))).toEqual([]);
  const kept = fs.readdirSync(profiles).filter((name) => name.startsWith(`${key}.previous-`));
  expect(kept).toHaveLength(1);
  expect(fs.readFileSync(path.join(profiles, kept[0]!, "earlier"), "utf8")).toBe("retained");
});

it("a cache that cannot be set aside stops before any new state and is retried on the next start", async () => {
  const nativeFs = require("node:fs") as typeof import("node:fs");
  const rename = vi.spyOn(nativeFs, "renameSync").mockImplementationOnce(() => {
    throw Object.assign(new Error("C:\\private\\path is locked"), { code: "EBUSY" });
  });
  const locked = await packagedLaunch({ response: 0, prepare: replacedFolder });
  rename.mockRestore();
  expect(locked.error.mock.calls[0]![1]).toContain("Reason: EBUSY\n");
  expect(locked.error.mock.calls[0]![1]).not.toContain("private");
  expect(fs.existsSync(path.join(locked.program, "QA State"))).toBe(false);
  const retried = await packagedLaunch({ base: locked.base, response: 0 });
  expect(retried.ask).toHaveBeenCalledTimes(1);
  expect(retried.error).not.toHaveBeenCalled();
  expect(retried.live.size).toBe(1);
});

it("actual packaged preload omits experimental capture while preserving fixed state, reader, catalog and clean-flush APIs", () => {
  const base = root(),
    program = path.join(base, "program");
  fs.mkdirSync(program);
  const store = createQaState({ programRoot: program, schema });
  const first = store.bootstrap({
    values: {},
    journalPending: false,
    cacheKey: null,
  }) as QaPortableState;
  const restore = installPreload(store);
  try {
    const api = (window as unknown as { ctqaDesktop: Record<string, unknown> }).ctqaDesktop;
    for (const name of ["beginCapture", "readCaptureMember", "finishCapture", "cancelCapture"])
      expect(Object.hasOwn(api, name)).toBe(false);
    for (const name of [
      "readQaState",
      "compareQaState",
      "startFolderScan",
      "nextFolderBatch",
      "endFolderScan",
      "listCatalog",
      "saveCopy",
    ])
      expect(typeof api[name]).toBe("function");
    const read = api["readQaState"];
    if (typeof read !== "function") throw Error("SYNTHETIC_STATE_API_MISSING");
    expect((read() as QaPortableState).token).toEqual(first.token);
    expect(window.ctqaFlushPortableState?.()).toBe(true);
    expect((store.read() as QaPortableState).token).toEqual(first.token);
  } finally {
    restore();
  }
});

it("stale interrupted cache at a reused path cannot borrow a copied document token or change any destination/cache byte", () => {
  const base = root(),
    program = path.join(base, "program");
  fs.mkdirSync(program);
  const config = normalizeConfig({ ...DEFAULT, sources: [] }),
    native = schema.toSettingsJson(config);
  const store = createQaState({ programRoot: program, schema, nativeText: () => native });
  store.bootstrap({
    values: { "qa-settings": JSON.stringify(config), "qa-filings": "{}" },
    journalPending: false,
    cacheKey: null,
  });
  const restore = installPreload(store);
  const journal = JSON.stringify({
    version: 4,
    kind: "filings",
    pre: { filings: "{}", history: null },
    target: {
      filings: '{"old":"Monthly"}',
      history: filingHistoryText([{ id: "old", type: "Monthly", previous: undefined, at: 1 }]),
    },
  });
  localStorage.setItem(SETTINGS_JOURNAL, journal);
  localStorage.setItem("qa-filings", '{"old":"Monthly"}');
  restore();
  const replacement = JSON.parse(fs.readFileSync(store.place.file, "utf8"));
  replacement.rootId = "12345678-1234-4234-8234-123456789abc";
  replacement.values["qa-filings"] = '{"copied":"Other"}';
  replacement.values[FILING_HISTORY_KEY] = filingHistoryText([
    { id: "copied", type: "Other", previous: undefined, at: 2 },
  ]);
  fs.writeFileSync(store.place.file, JSON.stringify(replacement));
  const before = fs.readFileSync(store.place.file),
    cache = { ...localStorage };
  expect(() => installPreload(store)).toThrow("QA_BOOTSTRAP_FAILED");
  expect(fs.readFileSync(store.place.file)).toEqual(before);
  expect({ ...localStorage }).toEqual(cache);
  expect(localStorage.getItem(SETTINGS_JOURNAL)).toBe(journal);
  expect(window.ctqaPortableEnabled).toBe(false);
});

it("actual preload binding permits originating preimage rollback and recognizes its exact committed target after a lost CAS response", async () => {
  const base = root(),
    program = path.join(base, "program");
  fs.mkdirSync(program);
  const config = normalizeConfig({ ...DEFAULT, sources: [] }),
    native = schema.toSettingsJson(config);
  const store = createQaState({ programRoot: program, schema, nativeText: () => native });
  const original = store.bootstrap({
    values: { "qa-settings": JSON.stringify(config), "qa-filings": "{}" },
    journalPending: false,
    cacheKey: null,
  }) as QaPortableState;
  const history = filingHistoryText([
    { id: "__proto__", type: "Monthly", previous: undefined, at: 1 },
  ]);
  const journal = JSON.stringify({
    version: 4,
    kind: "filings",
    pre: { filings: "{}", history: null },
    target: { filings: '{"__proto__":"Monthly"}', history },
  });
  let restore = installPreload(store);
  const stage = () => {
    localStorage.setItem(SETTINGS_JOURNAL, journal);
    localStorage.setItem("qa-filings", '{"__proto__":"Monthly"}');
    localStorage.setItem(FILING_HISTORY_KEY, history);
  };
  const recover = () =>
    recoverSettings({
      portable: true,
      portableRecoveryCommitted: window.ctqaPortableRecoveryCommitted === true,
      get: (k) => localStorage.getItem(k),
      set: (k, v) => localStorage.setItem(k, v),
      remove: (k) => localStorage.removeItem(k),
      lock: (action) => action(),
    });
  try {
    stage();
    restore();
    restore = installPreload(store);
    expect(window.ctqaPortableRecoveryCommitted).toBe(false);
    await recover();
    expect(localStorage.getItem("qa-filings")).toBe("{}");
    expect(localStorage.getItem(FILING_HISTORY_KEY)).toBe(null);
    expect((store.read() as QaPortableState).token).toEqual(original.token);
    restore();
    let lose = true;
    restore = installPreload(store, undefined, () => {
      if (lose) {
        lose = false;
        throw Error("SYNTHETIC_LOST_RESPONSE");
      }
    });
    stage();
    expect(() => localStorage.removeItem(SETTINGS_JOURNAL)).toThrow("QA_STATE_IO");
    const committed = store.read() as QaPortableState;
    expect(committed.token.revision).toBe(original.token.revision + 1);
    expect(localStorage.getItem(SETTINGS_JOURNAL)).toBe(journal);
    restore();
    restore = installPreload(store);
    expect(window.ctqaPortableRecoveryCommitted).toBe(true);
    await recover();
    expect(localStorage.getItem("qa-filings")).toBe('{"__proto__":"Monthly"}');
    expect(localStorage.getItem(FILING_HISTORY_KEY)).toBe(history);
    expect(localStorage.getItem(SETTINGS_JOURNAL)).toBe(null);
    expect(localStorage.getItem("qa-portable-recovery-v1")).toBe(null);
    expect((store.read() as QaPortableState).token).toEqual(committed.token);
  } finally {
    restore();
  }
});

it("actual provider blocks valid native/portable settings disagreement before startup writes and preserves decisions/history", async () => {
  const h = nativeCaptureHarness();
  let restore: (() => void) | undefined;
  try {
    const config = normalizeConfig({ ...DEFAULT, sources: [], dueDay: 10 }),
      native = schema.toSettingsJson(config);
    await h.call("ctqa:compareSettings", null, native);
    const first = (await h.call("ctqa:readQaState", {
      values: {
        "qa-settings": JSON.stringify(config),
        "qa-filings": '{"retained":"Monthly"}',
        [FILING_HISTORY_KEY]: filingHistoryText([
          { id: "retained", type: "Monthly", previous: undefined, at: 1 },
        ]),
      },
      journalPending: false,
      cacheKey: null,
    })) as QaPortableState;
    const store = createQaState({
      programRoot: h.profile,
      schema,
      nativeText: () => h.native.settingsStore.read(),
    });
    restore = installPreload(store, (channel, ...args) => h.call(channel, ...args));
    const changed = schema.toSettingsJson({ ...config, dueDay: 11 });
    fs.writeFileSync(h.native.settingsPath(), changed);
    const before = fs.readFileSync(store.place.file),
      hook = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(hook.result.current.startupError).toMatch(/disagree/));
    expect(hook.result.current.catalogReadyForScan).toBe(false);
    expect(() => localStorage.setItem("qa-log", "[]")).toThrow("QA_STATE_IO");
    expect(fs.readFileSync(store.place.file)).toEqual(before);
    expect(h.native.settingsStore.read()).toBe(changed);
    expect((store.read() as QaPortableState).values).toEqual(first.values);
    expect(() => store.bootstrap()).toThrow("QA_STATE_SETTINGS_CONFLICT");
  } finally {
    cleanup();
    restore?.();
    h.cleanup();
  }
});
