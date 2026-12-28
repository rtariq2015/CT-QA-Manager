import type { UnitConfig, Source } from "./qa-settings";
type NativeEvent = { sender: object; senderFrame: object };
type NativeResult = { ok: boolean; id?: string; diagnostic?: { code: string } };
type NativeHandler = (event: NativeEvent, source: Source | string) => Promise<NativeResult>;
type EnumeratedScan = { total: number; next: () => Promise<{ done: boolean }> };
import { it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import * as schemaModule from "../../electron/unit-schema.mjs";
import { newUnit, newSource, bindingIsCurrent } from "./qa-identity";
import { DEFAULT, normalizeConfig, buildSettingsJson, parseSettingsJson } from "./qa-settings";
import { parseBackup } from "./qa-backup";
const { createRealFolder } = createRequire(import.meta.url)("../../electron/real-folder.cjs");
const pair = (a: string, b: string, provisional = false) => {
  const units = [newUnit("A", "xcite"), newUnit("B", "xcite")].map((u) => ({
    ...u,
    ...(provisional ? { provisional: true } : {}),
  }));
  return {
    ...DEFAULT,
    schemaVersion: 2,
    units,
    sources: [newSource(units[0]!, a), newSource(units[1]!, b)],
    assignments: {},
  };
};
it.each([
  ["/synthetic/qa", "/synthetic/qa/new"],
  ["/synthetic/qa/new", "/synthetic/qa"],
  ["C:\\QA", "c:/qa/new"],
  ["c:/QA/new", "C:\\qa"],
  ["/synthetic/qa", "/synthetic/qa"],
  ["C:\\QA\\..\\QA", "c:/QA/"],
])("rejects cross-unit overlapping ownership %s / %s", (a, b) => {
  expect(() => normalizeConfig(pair(a, b))).toThrow(/folder/i);
});
it.each([
  ["/synthetic/qa", "/synthetic/qa2"],
  ["/synthetic/QA", "/synthetic/qa/new"],
])("keeps distinct sibling/case-sensitive POSIX ownership %s / %s", (a, b) => {
  expect(normalizeConfig(pair(a, b)).sources).toHaveLength(2);
});
it("rejects missing schema discriminators including source-only v2 fields and incompatible backup envelopes", () => {
  const c = normalizeConfig(pair("/synthetic/a", "/synthetic/b"));
  const { schemaVersion, ...missing } = c;
  expect(() => normalizeConfig(missing)).toThrow();
  const { units, assignments, ...sourceOnly } = missing;
  expect(() => normalizeConfig(sourceOnly)).toThrow();
  const native = JSON.parse(buildSettingsJson(c));
  delete native.SchemaVersion;
  expect(() => parseSettingsJson(JSON.stringify(native))).toThrow();
  delete native.ScannerUnits;
  delete native.ReportAssignments;
  expect(() => parseSettingsJson(JSON.stringify(native))).toThrow();
  expect(() =>
    parseBackup(
      JSON.stringify({
        kind: "ctqa-backup",
        version: 3,
        filings: { r42: "Monthly" },
        settings: c,
      }),
    ),
  ).toThrow();
  expect(() =>
    parseBackup(
      JSON.stringify({
        kind: "ctqa-backup",
        version: 2,
        filings: { r42: "Monthly" },
        settings: missing,
      }),
    ),
  ).toThrow();
});
// Invoke the real native binding and scan handlers with synthetic dependency boundaries, no Electron process.
function nativeHandlers(
  config: UnitConfig,
  options: {
    enumerate?: () => Promise<EnumeratedScan>;
    realpath?: (p: string) => string | Promise<string>;
    login?: (s: Source) => void;
    windows?: boolean;
    packaged?: boolean;
  } = {},
) {
  let text = buildSettingsJson(config);
  const handlers: Record<string, NativeHandler> = {};
  const code = fs.readFileSync("electron/main.cjs", "utf8");
  const slice = code
    .slice(
      code.indexOf("async function bindingConfig("),
      code.indexOf("// Backup copies of every PDF read"),
    )
    .replace('await import("./unit-schema.mjs")', "schemaModule");
  const args = {
    process: { platform: options.windows ? "win32" : "linux" },
    app: { isPackaged: options.packaged === true },
    desktopSqlite: null,
    settingsStore: { read: () => text },
    schemaModule,
    fs: {
      promises: { readdir: async () => [] },
    },
    scanNetworkSource: createRequire(import.meta.url)("../../electron/network-access.cjs").scanNetworkSource,
    realFolder: createRealFolder({ realpath: options.realpath ?? ((p: string) => p) }),
    randomUUID: crypto.randomUUID,
    handleAppMessage: (name: string, fn: NativeHandler) => (handlers[name] = fn),
    folderFailure: (_s: Source, code: string) => ({
      ok: false,
      diagnostic: { code },
    }),
    openSourceFolder: async (s: Source, read: (p: string) => Promise<Record<string, unknown>>) => {
      options.login?.(s);
      return { ok: true, ...(await read(s.path)) };
    },
    localRefresh: { observe() {}, dispose() {} },
    libraryRoot: () => "/synthetic/archive",
    createFolderScan:
      options.enumerate ?? (async () => ({ total: 0, next: async () => ({ done: true }) })),
    catalog: { hasScopedSource: () => false },
  };
  new Function(...Object.keys(args), slice)(...Object.values(args));
  return {
    handlers,
    set: (c: UnitConfig) => (text = buildSettingsJson(c)),
    event: { sender: {}, senderFrame: {} },
  };
}
it.each(["ctqa:prepareNetworkFolder", "ctqa:startFolderScan"])(
  "%s keeps the installation's account for an exact portable binding without copying it to disk",
  async (action) => {
    const cfg = normalizeConfig(pair("\\\\synthetic\\qa\\reports", "/synthetic/other"));
    const saved = cfg.sources[0]!;
    saved.kind = "network";
    const login = vi.fn(),
      realpath = vi.fn((path: string) => path);
    const h = nativeHandlers(cfg, { windows: true, packaged: true, login, realpath });
    const request = { ...saved, user: "LAB\\fixture", password: "synthetic-only" };
    await expect(
      h.handlers[action]!(h.event, { ...request, path: "\\\\different\\qa" }),
    ).rejects.toThrow(/changed/);
    await expect(
      h.handlers[action]!(h.event, { ...request, bindingRevision: 999 }),
    ).rejects.toThrow(/changed/);
    await expect(h.handlers[action]!(h.event, { ...request, name: "other" })).rejects.toThrow(
      /changed/,
    );
    expect(login).not.toHaveBeenCalled();
    expect((await h.handlers[action]!(h.event, request)).ok).toBe(true);
    expect(login).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: saved.path, user: request.user }),
    );
    expect(login.mock.calls[0]![0]).not.toHaveProperty("password");
    expect(buildSettingsJson(cfg)).not.toContain("fixture");
    if (action === "ctqa:prepareNetworkFolder") expect(realpath).not.toHaveBeenCalled();
  },
);
it("does not replace an explicitly committed network account", async () => {
  const cfg = normalizeConfig(pair("\\\\synthetic\\qa", "/synthetic/other"));
  Object.assign(cfg.sources[0]!, { kind: "network", user: "LAB\\approved" });
  const login = vi.fn();
  const h = nativeHandlers(cfg, { windows: true, packaged: true, login });
  await h.handlers["ctqa:startFolderScan"]!(h.event, { ...cfg.sources[0]!, user: "LAB\\other" });
  expect(login).toHaveBeenCalledWith(expect.objectContaining({ user: "LAB\\approved" }));
});
it.each(["ctqa:startFolderScan", "ctqa:testFolder"])(
  "%s authenticates before a Windows probe and catches aliases before opening the folder",
  async (action) => {
    const cfg = normalizeConfig(pair("\\\\synthetic\\qa", "\\\\synthetic\\other"));
    cfg.sources[0]!.kind = "network";
    const calls: string[] = [];
    const native = nativeHandlers(cfg, {
      windows: true,
      login: () => calls.push("login"),
      realpath: () => {
        calls.push("probe");
        return "J:\\same";
      },
      enumerate: async () => {
        calls.push("enumerate");
        return { total: 0, next: async () => ({ done: true }) };
      },
    });
    await expect(native.handlers[action]!(native.event, cfg.sources[0]!)).rejects.toThrow(
      /ownership/,
    );
    expect(calls[0]).toBe("login");
    expect(calls).not.toContain("enumerate");
  },
);
it("releases failed native startup lease after delayed enumeration and permits another scan", async () => {
  const c = normalizeConfig(pair("/synthetic/a", "/synthetic/b"));
  let finish!: () => void;
  const ready = new Promise<void>((r) => (finish = r));
  let enumerations = 0;
  const native = nativeHandlers(c, {
    enumerate: async () => {
      if (enumerations++ === 0) await ready;
      return { total: 0, next: async () => ({ done: true }) };
    },
  });
  const pending = native.handlers["ctqa:startFolderScan"]!(native.event, c.sources[0]!);
  await Promise.resolve();
  await Promise.resolve();
  const changed = {
    ...c,
    sources: c.sources.map((s, i) =>
      i ? s : { ...s, path: "/synthetic/new", bindingRevision: 2 },
    ),
  };
  native.set(changed);
  finish();
  await expect(pending).rejects.toThrow(/changed/i);
  const next = await native.handlers["ctqa:startFolderScan"]!(native.event, changed.sources[0]!);
  expect(next.ok).toBe(true);
  expect(next.id).toBeTruthy();
});
it("valid native test and scan ignore another units blank unconfigured path", async () => {
  const c = normalizeConfig(pair("/synthetic/a", ""));
  const native = nativeHandlers(c);
  expect((await native.handlers["ctqa:testFolder"]!(native.event, c.sources[0]!)).ok).toBe(true);
  expect((await native.handlers["ctqa:startFolderScan"]!(native.event, c.sources[0]!)).ok).toBe(
    true,
  );
  expect(c.sources[1]!.path).toBe("");
});
it("retains provisional overlaps but blocks native scans including canonical aliases", async () => {
  const c = normalizeConfig(pair("/synthetic/qa", "/synthetic/qa/new", true));
  const native = nativeHandlers(c);
  await expect(
    native.handlers["ctqa:startFolderScan"]!(native.event, c.sources[0]!),
  ).rejects.toThrow(/ownership/i);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa02-overlap-"));
  try {
    fs.mkdirSync(path.join(dir, "qa"));
    fs.mkdirSync(path.join(dir, "qa", "nested"));
    fs.symlinkSync(path.join(dir, "qa", "nested"), path.join(dir, "alias"), "dir");
    const alias = normalizeConfig(pair(path.join(dir, "qa"), path.join(dir, "alias"), true));
    const linked = nativeHandlers(alias, { realpath: fs.realpathSync });
    await expect(
      linked.handlers["ctqa:testFolder"]!(linked.event, alias.sources[0]!),
    ).rejects.toThrow(/ownership/i);
    const handPickedNetwork = normalizeConfig({
      ...alias,
      sources: alias.sources.map((source) => ({ ...source, kind: "network" })),
    });
    const networkAlias = nativeHandlers(handPickedNetwork, { realpath: fs.realpathSync });
    await expect(
      networkAlias.handlers["ctqa:testFolder"]!(networkAlias.event, handPickedNetwork.sources[0]!),
    ).rejects.toThrow(/ownership/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
it("refuses a shared folder as soon as the other scanner's path can be reached again", async () => {
  const c = normalizeConfig(pair("/synthetic/a", "/synthetic/b"));
  const source = c.sources[0]!;
  let online = false;
  const native = nativeHandlers(c, {
    // Both scanners lead to one real folder, which is visible only while B can be reached.
    realpath: async (p) => {
      if (p === "/synthetic/b" && !online) throw new Error("SYNTHETIC_OFFLINE");
      return "/synthetic/shared";
    },
    enumerate: async () => ({ total: 100, next: async () => ({ done: false }) }),
  });
  const call = (name: string, argument: Source | string) =>
    native.handlers[name]!(native.event, argument);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  const scan = await call("ctqa:startFolderScan", source);
  await call("ctqa:nextFolderBatch", scan.id!);
  await settle();
  // B returns while A is being read.
  online = true;
  await call("ctqa:nextFolderBatch", scan.id!).catch(() => {});
  await settle();
  await expect(call("ctqa:nextFolderBatch", scan.id!)).rejects.toThrow(/ownership/i);
  await call("ctqa:endFolderScan", scan.id!);

  // B returns between two scans: the next one is refused before it reads any PDF.
  online = false;
  await call("ctqa:testFolder", source).catch(() => {});
  await call("ctqa:testFolder", source);
  await settle();
  online = true;
  await expect(call("ctqa:startFolderScan", source)).rejects.toThrow(/ownership/i);
});
it.each(["ctqa:startFolderScan", "ctqa:testFolder"])(
  "%s refuses a shared folder that only the login makes reachable",
  async (action) => {
    const units = ["A", "C", "D", "E", "B"].map((name) => newUnit(name, "xcite"));
    const c = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units,
      sources: units.map((unit) => newSource(unit, `/synthetic/${unit.name.toLowerCase()}`)),
      assignments: {},
    });
    let online = false;
    const native = nativeHandlers(c, {
      // C, D and E stay offline and are slow to say so. They are listed before B.
      realpath: async (p) => {
        if (p === "/synthetic/a" || (p === "/synthetic/b" && online)) return "/synthetic/shared";
        if (p !== "/synthetic/b") await new Promise((resolve) => setTimeout(resolve, 20));
        throw new Error("SYNTHETIC_OFFLINE");
      },
      login: () => (online = true),
    });
    await expect(native.handlers[action]!(native.event, c.sources[0]!)).rejects.toThrow(
      /ownership/i,
    );
  },
);

it("waits for slow eventual cross-scanner aliases before authorizing native access", async () => {
  vi.useFakeTimers();
  try {
    const config = normalizeConfig(pair("/synthetic/a", "/synthetic/b", true));
    const native = nativeHandlers(config, {
      realpath: (p) =>
        p.endsWith("b")
          ? new Promise<string>((resolve) =>
              setTimeout(() => resolve("/synthetic/a/nested"), 6_000),
            )
          : p,
    });
    let settled = false;
    const pending = native.handlers["ctqa:testFolder"]!(native.event, config.sources[0]!).finally(
      () => {
        settled = true;
      },
    );
    const rejection = expect(pending).rejects.toThrow(/ownership/i);
    await vi.advanceTimersByTimeAsync(5_001);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(999);
    await rejection;
  } finally {
    vi.useRealTimers();
  }
});
it("rejects persisted disabled bindings without changing revision and retains legacy and historical access", async () => {
  const config = normalizeConfig(pair("/synthetic/a", "/synthetic/b"));
  const source = config.sources[0]!;
  const binding = {
    sourceId: source.id!,
    unitId: source.unitId!,
    bindingRevision: source.bindingRevision!,
  };
  expect(bindingIsCurrent(config, binding)).toBe(true);
  const native = nativeHandlers(config);
  const scan = await native.handlers["ctqa:startFolderScan"]!(native.event, source);
  const disabled = {
    ...config,
    sources: config.sources.map((s) => (s.id === source.id ? { ...s, enabled: false } : s)),
  };
  native.set(disabled);
  expect(disabled.sources[0]!.bindingRevision).toBe(binding.bindingRevision);
  expect(bindingIsCurrent(disabled, binding)).toBe(false);
  expect(bindingIsCurrent(disabled, { unitId: source.unitId! })).toBe(true);
  await expect(native.handlers["ctqa:nextFolderBatch"]!(native.event, scan.id!)).rejects.toThrow(
    /binding changed/i,
  );
  await expect(native.handlers["ctqa:testFolder"]!(native.event, source)).rejects.toThrow(
    /binding changed/i,
  );
  native.set(config);
  expect((await native.handlers["ctqa:testFolder"]!(native.event, source)).ok).toBe(true);
});
it("discards an in-flight native batch if its source is disabled before delivery", async () => {
  const config = normalizeConfig(pair("/synthetic/a", "/synthetic/b")),
    source = config.sources[0]!;
  let finish!: () => void, entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pendingBatch = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const native = nativeHandlers(config, {
    enumerate: async () => ({
      total: 0,
      next: async () => {
        entered();
        await pendingBatch;
        return { done: true };
      },
    }),
  });
  const scan = await native.handlers["ctqa:startFolderScan"]!(native.event, source);
  const batch = native.handlers["ctqa:nextFolderBatch"]!(native.event, scan.id!);
  await started;
  native.set({ ...config, sources: config.sources.map((s) => ({ ...s, enabled: false })) });
  finish();
  await expect(batch).rejects.toThrow(/binding changed/i);
});
