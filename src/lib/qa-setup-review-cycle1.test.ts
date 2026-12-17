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
// These named cases require positive directory-sync setup durability, unavailable on Windows.
const posixSetup = it.skipIf(process.platform === "win32");

const require = createRequire(import.meta.url);
const { createSetupStore } = require("../../electron/setup-store.cjs");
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
async function fixture(
  options: {
    fail?: string;
    drain?: () => Promise<void>;
    requesterLive?: (owner: object) => boolean;
  } = {},
) {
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
    chunk + "\nreturn settingsStore;",
  )(
    () => ({ createSettingsStore }),
    () => file,
    catalog,
    "ctqa://app/",
    schemaModule,
    createRealFolder(),
    { isPackaged: false },
  );
  await native.write(buildSettingsJson(before), null);
  const unit = newUnit("New Xcite", "xcite"),
    source = newSource(unit, path.join(base, unit.archiveRoot)),
    target = normalizeConfig({ ...before, units: [unit], sources: [source] });
  const state = new Map<string, string>([
    [SETTINGS_KEY, JSON.stringify(before)],
    ["qa-filings", '{"r42":"Monthly","__proto__":"Other"}'],
  ]);
  let failure = options.fail;
  const make = () =>
    createSetupStore({
      journalPath: () => journal,
      settings: native,
      libraryRoot: () => library,
      appBase: () => app,
      protectedPaths: () => [profile],
      schema: async () => schemaModule,
      picker: async () => base,
      locality: async () => "local",
      drain: options.drain ?? (async () => {}),
      requesterLive: options.requesterLive ?? (() => true),
      fault: (phase: string) => {
        if (failure === phase) {
          failure = undefined;
          throw Error("Injected " + phase);
        }
      },
    });
  const store = make(),
    owner = {};
  const adapter = (s = store): NonNullable<SettingsIO["setup"]> => ({
    assertSetupAvailable: () => s.availability(),
    beginSetup: (...args) => s.begin(owner, ...args),
    commitSetup: (...args) => s.commit(owner, ...args),
    recoverSetup: (...args) => s.recover(owner, ...args),
    finishSetup: (...args) => s.finish(owner, ...args),
  });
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
    setup: adapter(),
  };
  async function preview(s = store, requester = owner) {
    const selected = await s.pick(requester, "managed");
    return s.preview(requester, {
      target: buildSettingsJson(target),
      expected: native.read(),
      choices: [{ sourceId: source.id, token: selected.token }],
    });
  }
  return {
    root,
    app,
    profile,
    base,
    library,
    journal,
    file,
    before,
    catalog,
    native,
    unit,
    source,
    target,
    store,
    owner,
    io,
    state,
    adapter,
    make,
    preview,
  };
}
posixSetup.each(["committed", "corrupt"] as const)(
  "unrelated v2 journal cannot mutate filings or readiness around %s native setup",
  async (kind) => {
    const f = await fixture({ fail: "committed" }),
      plan = await f.preview();
    await expect(persistSettings(f.io, f.target, undefined, undefined, plan)).rejects.toThrow(
      /interrupted/,
    );
    const v2 = JSON.stringify({
      version: 2,
      pre: {
        settings: JSON.stringify(f.target),
        filings: '{"r42":"Other"}',
        native: f.native.read(),
      },
      written: f.native.read(),
    });
    f.state.set(SETTINGS_JOURNAL, v2);
    if (kind === "corrupt") fs.writeFileSync(f.journal, "{corrupt native setup preserved");
    const before = tree(f.root),
      local = [...f.state];
    await expect(recoverSettings(f.io)).rejects.toThrow(/paused/);
    expect(tree(f.root)).toEqual(before);
    expect([...f.state]).toEqual(local);
    // The actual provider must not publish readiness via the legacy no-op path either.
    for (const [key, value] of f.state) localStorage.setItem(key, value);
    const compare = vi.fn();
    Object.assign(window, {
      ctqaDesktop: {
        ...f.adapter(),
        readSettings: async () => f.native.read(),
        compareSettings: compare,
        listCatalog: async () => f.catalog.reports("ctqa://app/"),
        listFailedImports: async () => [],
      },
    });
    const hook = renderHook(() => useQa(), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.startupError).toMatch(/paused/));
      expect(hook.result.current.catalogReadyForScan).toBe(false);
      expect(localStorage.getItem("qa-filings")).toBe(f.state.get("qa-filings"));
      expect(localStorage.getItem(SETTINGS_JOURNAL)).toBe(v2);
      expect(compare).not.toHaveBeenCalled();
      expect(tree(f.root)).toEqual(before);
    } finally {
      hook.unmount();
    }
  },
);
it("read-only availability grants no recovery authority and genuine v2 rollback still works when native setup is absent", async () => {
  const f = await fixture(),
    native = f.native.read(),
    before = tree(f.root);
  expect(await f.store.availability()).toBeUndefined();
  expect(tree(f.root)).toEqual(before);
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
posixSetup(
  "changed existing nonempty intake without selection refuses preview before any effect; selected change is recoverable",
  async () => {
    const f = await fixture(),
      old = newUnit("Old Xcite", "xcite"),
      oldPath = path.join(f.root, "old"),
      newPath = path.join(f.root, "changed");
    fs.mkdirSync(oldPath);
    fs.mkdirSync(newPath);
    const oldSource = newSource(old, oldPath),
      baseline = normalizeConfig({ ...f.before, units: [old], sources: [oldSource] });
    await f.native.write(buildSettingsJson(baseline), f.native.read());
    const target = normalizeConfig({
        ...baseline,
        units: [old, f.unit],
        sources: [{ ...oldSource, path: newPath, bindingRevision: 2 }],
      }),
      pre = tree(f.root),
      local = [...f.state];
    await expect(
      f.store.preview(f.owner, {
        target: buildSettingsJson(target),
        expected: f.native.read(),
        choices: [],
      }),
    ).rejects.toThrow(/changed intake|selection/);
    expect(tree(f.root)).toEqual(pre);
    expect([...f.state]).toEqual(local);
    // Actual native choice points to base; use that exact changed path for the complete control.
    const good = normalizeConfig({
        ...target,
        sources: [{ ...oldSource, path: f.base, bindingRevision: 2 }],
      }),
      selected = await f.store.pick(f.owner, "existing");
    const plan = await f.store.preview(f.owner, {
      target: buildSettingsJson(good),
      expected: f.native.read(),
      choices: [{ sourceId: oldSource.id, token: selected.token }],
    });
    const beforeLocal = { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") };
    await f.store.begin(
      f.owner,
      plan.token,
      f.native.read(),
      beforeLocal,
      plan.digest,
      JSON.stringify(good),
    );
    const action = await f.make().recover({}, beforeLocal, plan.token);
    expect(action.decision).toBe("pending");
    expect(f.native.read()).toBe(buildSettingsJson(baseline));
  },
);
posixSetup("two managed choices for one unit cannot plan or adopt the same child", async () => {
  const f = await fixture(),
    second = newSource(f.unit, f.source.path),
    target = normalizeConfig({ ...f.target, sources: [f.source, second] });
  const a = await f.store.pick(f.owner, "managed"),
    b = await f.store.pick(f.owner, "managed"),
    pre = tree(f.root);
  await expect(
    f.store.preview(f.owner, {
      target: buildSettingsJson(target),
      expected: f.native.read(),
      choices: [
        { sourceId: f.source.id, token: a.token },
        { sourceId: second.id, token: b.token },
      ],
    }),
  ).rejects.toThrow(/overlaps|paused/);
  expect(tree(f.root)).toEqual(pre);
  expect(fs.existsSync(f.journal)).toBe(false);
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
    "setupStore",
    "APP_URL",
    "function attach(){\n" + body + "\n}\nattach();",
  )(win, api.invalidateRequester, undefined, "ctqa://app/");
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
posixSetup(
  "trusted requester epoch revocation during setup drain creates no intent and cannot revive old tokens",
  async () => {
    const life = lifecycle(),
      drain = deferred(),
      f = await fixture({
        drain: () => drain.promise,
        requesterLive: (owner) => {
          try {
            (owner as { check(): void }).check();
            return true;
          } catch {
            return false;
          }
        },
      });
    const owner = life.captureRequester(life.event),
      p = await f.preview(f.store, owner),
      pre = tree(f.root),
      local = { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") };
    const waiting = f.store.begin(owner, p.token, f.native.read(), local, p.digest);
    try {
      life.invalidateRequester(life.sender, f.store);
    } finally {
      drain.release();
      life.gate.release();
    }
    await expect(waiting).rejects.toThrow(/changed/);
    expect(tree(f.root)).toEqual(pre);
    const replacement = life.captureRequester({ ...life.event });
    expect(replacement).not.toBe(owner);
    await expect(
      f.store.begin(replacement, p.token, f.native.read(), local, p.digest),
    ).rejects.toThrow(/changed/);
    expect(tree(f.root)).toEqual(pre);
  },
);
posixSetup(
  "artifact unlink interruption preserves committed target and uncertain remaining artifacts paused",
  async () => {
    const f = await fixture({ fail: "artifact-unlinked" }),
      p = await f.preview();
    await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow(
      /interrupted/,
    );
    const native = f.native.read(),
      local = [...f.state],
      preserved = tree(f.root);
    expect(JSON.parse(fs.readFileSync(f.journal, "utf8")).decision).toBe("committed");
    f.io.setup = f.adapter(f.make());
    await expect(recoverSettings(f.io)).rejects.toThrow();
    expect(f.native.read()).toBe(native);
    expect([...f.state]).toEqual(local);
    expect(tree(f.root)).toEqual(preserved);
  },
);
posixSetup(
  "lost response after final journal unlink reconstructs committed target without rollback or duplicate folders",
  async () => {
    const f = await fixture({ fail: "journal-unlinked" }),
      p = await f.preview();
    await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow(
      /interrupted/,
    );
    expect(fs.existsSync(f.journal)).toBe(false);
    expect(f.io.get(SETTINGS_JOURNAL)).toBeNull();
    const preserved = tree(f.root),
      local = [...f.state];
    f.io.setup = f.adapter(f.make());
    await recoverSettings(f.io);
    expect([...f.state]).toEqual(local);
    expect(tree(f.root)).toEqual(preserved);
    expect(f.native.read()).toBe(buildSettingsJson(f.target));
  },
);
it("actual full-report assignment preflight refuses before setup directories or metadata change", async () => {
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
  await expect(
    // Windows lacks the planner's directory sync; retain actual native printed-model preflight.
    process.platform === "win32"
      ? f.native.preflight(buildSettingsJson(target), f.native.read())
      : f.store.preview(f.owner, {
          target: buildSettingsJson(target),
          expected: f.native.read(),
          choices: [],
        }),
  ).rejects.toThrow(/printed model/);
  expect(tree(f.root)).toEqual(before);
  expect([...f.state]).toEqual(local);
  expect(createHash("sha256").update(fs.readFileSync(archived)).digest("hex")).toBe(
    createHash("sha256").update(bytes).digest("hex"),
  );
  expect(report.printedStatus).toBe("NOT OK");
});
