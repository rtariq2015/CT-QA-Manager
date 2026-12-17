import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import * as schema from "../../electron/unit-schema.mjs";
import { buildSettingsJson, normalizeConfig, SETTINGS_KEY } from "./qa-settings";
import { newSource, newUnit } from "./qa-identity";
import {
  persistSettings,
  recoverSettings,
  SETTINGS_JOURNAL,
  type SettingsIO,
} from "./qa-settings-transaction";
// These named cases require positive directory-sync setup durability, unavailable on Windows.
const posixSetup = it.skipIf(process.platform === "win32");
const require = createRequire(import.meta.url);
const { createSetupStore } = require("../../electron/setup-store.cjs");
const { createSettingsStore } = require("../../electron/settings-store.cjs");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function tree(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (at: string) => {
    for (const item of fs.readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, item.name);
      result[path.relative(root, file)] = item.isDirectory()
        ? "directory"
        : item.isSymbolicLink()
          ? "link:" + fs.readlinkSync(file)
          : fs.readFileSync(file).toString("hex");
      if (item.isDirectory()) walk(file);
    }
  };
  walk(root);
  return result;
}
async function fixture(
  options: {
    mode?: "existing" | "managed";
    present?: boolean;
    locality?: string;
    fail?: string;
    libraryPresent?: boolean;
  } = {},
) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "ctqa03d-"));
  roots.push(root);
  const app = path.join(root, "app"),
    profile = path.join(root, "profile"),
    base = path.join(root, "intake-base"),
    existing = path.join(root, "read-only-intake");
  for (const folder of [app, profile, base, existing]) fs.mkdirSync(folder);
  fs.writeFileSync(
    path.join(existing, "sentinel.txt"),
    "synthetic existing intake must remain unchanged",
  );
  const library = path.join(app, "QA Library"),
    journal = path.join(profile, "ctqa-setup-journal.json"),
    settingsFile = path.join(profile, "Settings.json");
  if (options.libraryPresent) fs.mkdirSync(library);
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
  const native = createSettingsStore(
    () => settingsFile,
    async (text: string) => schema.fromSettingsJson(text),
  );
  if (options.present !== false) await native.write(buildSettingsJson(before), null);
  const unit = newUnit("CT Xcite New", "xcite", "", { location: "Synthetic Bay" });
  const mode = options.mode ?? "managed",
    intake = mode === "managed" ? path.join(base, unit.archiveRoot) : existing;
  const source = newSource(unit, intake);
  const target = normalizeConfig({ ...before, units: [unit], sources: [source] });
  let failure = options.fail,
    selection: string | null = mode === "managed" ? base : existing;
  const fault = (phase: string) => {
    if (phase === failure) {
      failure = undefined;
      throw Error("Injected " + phase);
    }
  };
  const owner = {},
    state = new Map<string, string>();
  const filings = '{"r42":"Monthly","__proto__":"Other"}';
  if (options.present !== false) {
    state.set(SETTINGS_KEY, JSON.stringify(before));
    state.set("qa-filings", filings);
  }
  const fresh = () =>
    createSetupStore({
      journalPath: () => journal,
      settings: native,
      libraryRoot: () => library,
      appBase: () => app,
      protectedPaths: () => [profile],
      schema: async () => schema,
      picker: async () => selection,
      locality: async () => options.locality ?? "local",
      fault,
    });
  const store = fresh();
  const adapter = (value = store): NonNullable<SettingsIO["setup"]> => ({
    assertSetupAvailable: () => value.availability(),
    beginSetup: (...args) => value.begin(owner, ...args),
    commitSetup: (...args) => value.commit(owner, ...args),
    recoverSetup: (...args) => value.recover(owner, ...args),
    finishSetup: (...args) => value.finish(owner, ...args),
  });
  const io: SettingsIO = {
    get: (k) => state.get(k) ?? null,
    set: (k, v) => {
      state.set(k, v);
    },
    remove: (k) => {
      state.delete(k);
    },
    readNative: async () => native.read(),
    writeNative: (next, expected) => native.write(next, expected),
    setup: adapter(),
  };
  const choose = async (value = store) => {
    const selected = await value.pick(owner, mode);
    if (!selected) throw Error("Synthetic picker unexpectedly cancelled");
    return value.preview(owner, {
      target: buildSettingsJson(target),
      expected: native.read(),
      choices: [{ sourceId: source.id, token: selected.token }],
    });
  };
  return {
    root,
    app,
    profile,
    base,
    existing,
    library,
    journal,
    settingsFile,
    before,
    native,
    unit,
    source,
    target,
    intake,
    store,
    fresh,
    owner,
    state,
    io,
    choose,
    adapter,
    filings,
    select: (p: string | null) => {
      selection = p;
    },
  };
}
posixSetup.each(["existing", "managed"] as const)(
  "creates only exact planned %s/new archive folders and preserves decisions and sentinels",
  async (mode) => {
    const f = await fixture({ mode });
    if (mode === "existing") fs.chmodSync(f.existing, 0o555);
    try {
      const pre = tree(f.root),
        nativePre = f.native.read(),
        beforeFilings = f.io.get("qa-filings");
      const plan = await f.choose();
      expect(tree(f.root)).toEqual(pre);
      expect(plan.intakes).toEqual([{ sourceId: f.source.id, path: f.intake }]);
      expect(plan.archives).toEqual([path.join(f.library, f.unit.archiveRoot)]);
      await persistSettings(
        f.io,
        f.target,
        undefined,
        { native: nativePre, local: f.io.get(SETTINGS_KEY) },
        plan,
      );
      expect(f.native.read()).toBe(buildSettingsJson(f.target));
      expect(f.io.get(SETTINGS_KEY)).toBe(JSON.stringify(f.target));
      expect(f.io.get("qa-filings")).toBe(beforeFilings);
      expect(fs.readFileSync(path.join(f.existing, "sentinel.txt"), "utf8")).toBe(
        "synthetic existing intake must remain unchanged",
      );
      expect(fs.readdirSync(path.join(f.library, f.unit.archiveRoot))).toEqual([]);
      if (mode === "managed") expect(fs.readdirSync(f.intake)).toEqual([]);
      else expect(fs.readdirSync(f.existing)).toEqual(["sentinel.txt"]);
      expect(fs.existsSync(f.journal)).toBe(false);
      expect(f.io.get(SETTINGS_JOURNAL)).toBeNull();
      expect(f.target.units[0]!.id).toBe(f.unit.id);
      expect(f.target.sources[0]!.bindingRevision).toBe(1);
      if (mode === "existing") expect(fs.statSync(f.existing).mode & 0o222).toBe(0);
    } finally {
      if (mode === "existing") fs.chmodSync(f.existing, 0o755);
    }
  },
);
posixSetup(
  "existing-folder pick/cancel is read-only and managed remote/unknown/preexisting children refuse without writes",
  async () => {
    const cancelled = await fixture();
    cancelled.select(null);
    const original = tree(cancelled.root);
    expect(await cancelled.store.pick(cancelled.owner, "managed")).toBeNull();
    expect(tree(cancelled.root)).toEqual(original);
    for (const locality of ["unknown", "remote"]) {
      const f = await fixture({ locality }),
        pre = tree(f.root);
      await expect(f.choose()).rejects.toThrow(/verified local/);
      expect(tree(f.root)).toEqual(pre);
    }
    for (const nonempty of [false, true]) {
      const f = await fixture();
      fs.mkdirSync(f.intake);
      if (nonempty) fs.writeFileSync(path.join(f.intake, "unknown.txt"), "keep");
      const pre = tree(f.root);
      await expect(f.choose()).rejects.toThrow(/already exists/);
      expect(tree(f.root)).toEqual(pre);
    }
  },
);
posixSetup(
  "rejects aliases, protected overlap, wrong requester, changed digest/settings/base and leaves no intent",
  async () => {
    const f = await fixture();
    const alias = path.join(f.root, "alias");
    fs.symlinkSync(f.base, alias, "dir");
    f.select(alias);
    await expect(f.store.pick(f.owner, "managed")).rejects.toThrow(/Aliased/);
    f.select(f.base);
    const selected = await f.store.pick(f.owner, "managed");
    await expect(
      f.store.preview(
        {},
        {
          target: buildSettingsJson(f.target),
          expected: f.native.read(),
          choices: [{ sourceId: f.source.id, token: selected.token }],
        },
      ),
    ).rejects.toThrow(/changed/);
    const plan = await f.choose(),
      local = { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") };
    await expect(
      f.store.begin({}, plan.token, f.native.read(), local, plan.digest),
    ).rejects.toThrow(/changed/);
    await expect(
      f.store.begin(f.owner, plan.token, f.native.read(), local, "changed"),
    ).rejects.toThrow(/changed/);
    fs.renameSync(f.base, f.base + "-retained");
    fs.mkdirSync(f.base);
    await expect(
      f.store.begin(f.owner, plan.token, f.native.read(), local, plan.digest),
    ).rejects.toThrow(/changed/);
    expect(fs.existsSync(f.journal)).toBe(false);
    const g = await fixture(),
      stale = await g.choose(),
      oldNative = g.native.read();
    await g.native.write(buildSettingsJson({ ...g.before, dueDay: 11 }), g.native.read());
    await expect(
      persistSettings(g.io, g.target, undefined, { native: oldNative }, stale),
    ).rejects.toThrow(/changed elsewhere/);
    expect(fs.existsSync(g.intake)).toBe(false);
    await recoverSettings(g.io);
    expect(g.native.read()).toBe(buildSettingsJson({ ...g.before, dueDay: 11 }));
    expect(g.io.get(SETTINGS_JOURNAL)).toBeNull();
  },
);
posixSetup(
  "duplicate begin returns one transaction, wrong-window commit fails, and native barrier stays closed until finish",
  async () => {
    const f = await fixture(),
      p = await f.choose(),
      pre = f.native.read(),
      local = { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") };
    const first = await f.store.begin(f.owner, p.token, pre, local, p.digest),
      owned = tree(f.root);
    expect(await f.store.begin(f.owner, p.token, pre, local, p.digest)).toEqual(first);
    expect(tree(f.root)).toEqual(owned);
    expect(() => f.store.assertAvailable()).toThrow(/paused/);
    await expect(
      f.store.commit({}, p.token, { settings: JSON.stringify(f.target), filings: local.filings }),
    ).rejects.toThrow(/changed/);
    const recovery = await f.store.recover(f.owner, local, p.token);
    expect(recovery.decision).toBe("pending");
    await f.store.finish(f.owner, p.token, recovery.local, true);
    expect(f.native.read()).toBe(pre);
    expect(fs.existsSync(f.intake)).toBe(false);
    expect(() => f.store.assertAvailable()).not.toThrow();
  },
);
posixSetup.each(["intent", "owned", "native"])(
  "fresh reconstruction rolls back precommit %s with exact present/absent preimages",
  async (phase) => {
    for (const present of [false, true]) {
      const f = await fixture({ present, fail: phase }),
        preNative = f.native.read(),
        preLocal = f.io.get(SETTINGS_KEY),
        preFilings = f.io.get("qa-filings"),
        p = await f.choose();
      await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow(
        /interrupted/,
      );
      expect(f.store.pending()).toBe(true);
      f.io.setup = f.adapter(f.fresh());
      await recoverSettings(f.io);
      expect(f.native.read()).toBe(preNative);
      expect(f.io.get(SETTINGS_KEY)).toBe(preLocal);
      expect(f.io.get("qa-filings")).toBe(preFilings);
      expect(fs.existsSync(f.intake)).toBe(false);
      expect(fs.existsSync(f.library)).toBe(false);
      expect(fs.existsSync(f.journal)).toBe(false);
    }
  },
);
posixSetup.each(["creating", "mkdir"])(
  "ownership gap at %s preserves artifacts and blocks recovery rather than adoption",
  async (phase) => {
    const f = await fixture({ fail: phase }),
      p = await f.choose(),
      native = f.native.read(),
      local = f.io.get(SETTINGS_KEY);
    await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow(
      /interrupted/,
    );
    const preserved = tree(f.root);
    f.io.setup = f.adapter(f.fresh());
    await expect(recoverSettings(f.io)).rejects.toThrow(/orphan|pending/);
    expect(tree(f.root)).toEqual(preserved);
    expect(f.native.read()).toBe(native);
    expect(f.io.get(SETTINGS_KEY)).toBe(local);
  },
);
posixSetup.each(["committed", "cleanup", "finished"])(
  "postcommit %s failure completes target after reconstruction and never restores preimage",
  async (phase) => {
    const f = await fixture({ fail: phase }),
      p = await f.choose();
    await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow(
      /interrupted/,
    );
    expect(f.native.read()).toBe(buildSettingsJson(f.target));
    f.io.setup = f.adapter(f.fresh());
    await recoverSettings(f.io);
    expect(f.native.read()).toBe(buildSettingsJson(f.target));
    expect(f.io.get(SETTINGS_KEY)).toBe(JSON.stringify(f.target));
    expect(f.io.get("qa-filings")).toBe(f.filings);
    expect(fs.readdirSync(f.intake)).toEqual([]);
    expect(fs.readdirSync(path.join(f.library, f.unit.archiveRoot))).toEqual([]);
    expect(fs.existsSync(f.journal)).toBe(false);
  },
);
posixSetup(
  "local write and local-journal removal failures remain recoverable without a silent future effect",
  async () => {
    for (const failure of ["local", "journal"] as const) {
      const f = await fixture(),
        plan = await f.choose(),
        set = f.io.set,
        remove = f.io.remove;
      let fail = true;
      f.io.set = (key, value) => {
        if (fail && failure === "local" && key === SETTINGS_KEY) throw Error("Synthetic denied");
        set(key, value);
      };
      f.io.remove = (key) => {
        if (fail && failure === "journal" && key === SETTINGS_JOURNAL)
          throw Error("Synthetic denied");
        remove(key);
      };
      await expect(persistSettings(f.io, f.target, undefined, undefined, plan)).rejects.toThrow(
        /interrupted/,
      );
      fail = false;
      f.io.setup = f.adapter(f.fresh());
      await recoverSettings(f.io);
      expect(f.io.get(SETTINGS_KEY)).toBe(
        JSON.stringify(failure === "local" ? f.before : f.target),
      );
      expect(f.io.get("qa-filings")).toBe(f.filings);
    }
  },
);
posixSetup(
  "unknown contents, replaced directory identities, corrupt journal and newer filings preserve raw artifacts paused",
  async () => {
    for (const damage of ["contents", "replace", "journal", "filings"] as const) {
      const f = await fixture({ fail: "native" }),
        p = await f.choose();
      await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow(
        /interrupted/,
      );
      if (damage === "contents")
        fs.writeFileSync(path.join(f.intake, "unexpected"), "keep all bytes");
      if (damage === "replace") {
        fs.renameSync(f.intake, f.intake + "-original");
        fs.mkdirSync(f.intake);
        fs.writeFileSync(path.join(f.intake, "replacement"), "keep");
      }
      if (damage === "journal") fs.writeFileSync(f.journal, "{corrupt-but-preserved");
      if (damage === "filings") f.state.set("qa-filings", '{"r42":"Other"}');
      const preserved = tree(f.root),
        local = [...f.state];
      f.io.setup = f.adapter(f.fresh());
      await expect(recoverSettings(f.io)).rejects.toThrow();
      expect(tree(f.root)).toEqual(preserved);
      expect([...f.state]).toEqual(local);
    }
  },
);
it("native preflight has zero writes, refuses malformed target, and write rechecks CAS after awaited validation", async () => {
  const f = await fixture(),
    before = tree(f.root),
    pre = f.native.read();
  await f.native.preflight(buildSettingsJson(f.target), pre);
  expect(tree(f.root)).toEqual(before);
  await expect(f.native.preflight('{"SchemaVersion":999}', pre)).rejects.toThrow();
  expect(tree(f.root)).toEqual(before);
  let release: (() => void) | undefined;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const native = createSettingsStore(
    () => f.settingsFile,
    async (text: string) => {
      schema.fromSettingsJson(text);
      await gate;
    },
  );
  const waiting = native.write(buildSettingsJson(f.target), pre);
  try {
    fs.writeFileSync(f.settingsFile, buildSettingsJson({ ...f.before, dueDay: 12 }));
  } finally {
    release?.();
  }
  await expect(waiting).rejects.toThrow(/changed/);
  expect(fs.existsSync(f.intake)).toBe(false);
});
posixSetup(
  "actual IPC registration blocks direct writers during unresolved setup but preserves main-frame checks and lease release",
  async () => {
    const f = await fixture({ fail: "intent" }),
      p = await f.choose();
    await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow();
    const main = fs.readFileSync(path.resolve("electron/main.cjs"), "utf8"),
      handlers = new Map<string, (...args: unknown[]) => unknown>();
    const chunk = main.slice(
      main.indexOf("let offsiteWrite;"),
      main.indexOf("const settingsPath ="),
    );
    const api = new Function(
      "ipcMain",
      "APP_URL",
      "store",
      "require",
      chunk + "\nsetupStore = store; return handleAppMessage;",
    )(
      {
        handle: (name: string, action: (...args: unknown[]) => unknown) =>
          handlers.set(name, action),
      },
      "ctqa://app/",
      f.store,
      (name: string) => {
        if (name !== "./write-barrier.cjs") throw new Error("Unexpected synthetic dependency");
        return require("../../electron/write-barrier.cjs");
      },
    );
    const write = vi.fn();
    api("ctqa:saveCopy", write);
    api("ctqa:endFolderScan", write);
    const frame = { url: "ctqa://app/#/settings" },
      event = { senderFrame: frame, sender: { mainFrame: frame } };
    expect(() => handlers.get("ctqa:saveCopy")!(event)).toThrow(/paused/);
    expect(write).not.toHaveBeenCalled();
    handlers.get("ctqa:endFolderScan")!(event);
    expect(write).toHaveBeenCalledTimes(1);
    expect(() =>
      handlers.get("ctqa:saveCopy")!({ ...event, senderFrame: { url: "ctqa://app/" } }),
    ).toThrow(/app window/);
  },
);

// Provider controls use the real journal/native module; only Electron transport/picker is injected.
import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QaProvider, useQa } from "./qa-store";
import { pauseImports } from "./qa-import-gate";
import { settingsBaseToken } from "./qa-setup";
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QaProvider, null, children);
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
function bridgeFor(f: Awaited<ReturnType<typeof fixture>>, native = f.fresh()) {
  const { createCatalog } = require("../../electron/catalog.cjs");
  const catalog = createCatalog(() => f.library);
  const bridge = {
    ...f.adapter(native),
    readSettings: async () => f.native.read(),
    compareSettings: vi.fn((expected: string | null, next: string | null) =>
      f.native.write(next, expected),
    ),
    listCatalog: async () => catalog.reports("ctqa://app/"),
    listFailedImports: async () => [],
    saveLogin: vi.fn(),
    approveLegacyLogin: vi.fn(),
  };
  Object.assign(window, { ctqaDesktop: bridge });
  return bridge;
}
posixSetup(
  "actual provider startup recovers linked native intent before readiness and preserves all filing keys",
  async () => {
    const f = await fixture({ fail: "native" }),
      p = await f.choose();
    await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow();
    for (const [key, value] of f.state) localStorage.setItem(key, value);
    const bridge = bridgeFor(f),
      hook = renderHook(() => useQa(), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
      expect(hook.result.current.config).toEqual(f.before);
      expect(localStorage.getItem("qa-filings")).toBe(f.filings);
      expect(fs.existsSync(f.intake)).toBe(false);
      expect(bridge.saveLogin).not.toHaveBeenCalled();
      expect(bridge.approveLegacyLogin).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
    }
  },
);
posixSetup(
  "actual provider keeps uncertain owned contents paused and does not publish or mutate local decisions",
  async () => {
    const f = await fixture({ fail: "native" }),
      p = await f.choose();
    await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow();
    fs.writeFileSync(path.join(f.intake, "unknown"), "preserve");
    for (const [key, value] of f.state) localStorage.setItem(key, value);
    const pre = tree(f.root),
      bridge = bridgeFor(f),
      hook = renderHook(() => useQa(), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.startupError).toMatch(/unknown contents/));
      expect(hook.result.current.catalogReadyForScan).toBe(false);
      expect(localStorage.getItem("qa-filings")).toBe(f.filings);
      expect(tree(f.root)).toEqual(pre);
      expect(bridge.compareSettings).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
    }
  },
);
posixSetup(
  "actual provider setup save publishes one complete target only after durable commit, without credential calls",
  async () => {
    const f = await fixture();
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.before));
    localStorage.setItem("qa-filings", f.filings);
    const bridge = bridgeFor(f, f.store),
      hook = renderHook(() => useQa(), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
      const plan = await f.choose(),
        begin = vi.spyOn(bridge, "beginSetup"),
        commit = vi.spyOn(bridge, "commitSetup"),
        finish = vi.spyOn(bridge, "finishSetup");
      await act(async () => {
        await hook.result.current.saveConfig(
          f.target,
          undefined,
          settingsBaseToken(hook.result.current.config),
          plan,
        );
      });
      expect(hook.result.current.config).toEqual(f.target);
      expect(hook.result.current.catalogReadyForScan).toBe(true);
      expect(begin).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem("qa-filings")).toBe(f.filings);
      expect(fs.existsSync(f.journal)).toBe(false);
      expect(bridge.saveLogin).not.toHaveBeenCalled();
      expect(bridge.approveLegacyLogin).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
    }
  },
);
posixSetup(
  "settings write refusal and pre-intent journal failure create no unsafe success and recover exact absence",
  async () => {
    for (const fail of ["native-write", "before-journal", "before-decision"] as const) {
      const f = await fixture({ present: false, ...(fail === "native-write" ? {} : { fail }) }),
        p = await f.choose();
      const write =
        fail === "native-write"
          ? vi.spyOn(f.native, "write").mockRejectedValueOnce(Error("Injected denied native write"))
          : null;
      await expect(persistSettings(f.io, f.target, undefined, undefined, p)).rejects.toThrow(
        /interrupted/,
      );
      f.io.setup = f.adapter(f.fresh());
      await recoverSettings(f.io);
      expect(f.native.read()).toBeNull();
      expect(f.io.get(SETTINGS_KEY)).toBeNull();
      expect(f.io.get("qa-filings")).toBeNull();
      expect(fs.existsSync(f.intake)).toBe(false);
      write?.mockRestore();
    }
  },
);
posixSetup(
  "explicit precommit cancellation restores recorded state only, and pre-begin cancel touches no filesystem",
  async () => {
    const f = await fixture(),
      p = await f.choose(),
      original = tree(f.root);
    await f.store.cancel(f.owner, p.token);
    expect(tree(f.root)).toEqual(original);
    const next = await f.choose(),
      local = { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") },
      pre = f.native.read();
    await f.store.begin(f.owner, next.token, pre, local, next.digest);
    const action = await f.store.cancel(f.owner, next.token, local);
    expect(action.local).toEqual(local);
    expect(f.native.read()).toBe(pre);
    await f.store.finish(f.owner, next.token, local, true);
    expect(fs.existsSync(f.intake)).toBe(false);
  },
);
posixSetup(
  "active native work drains before intent and active scan leases refuse setup without directory creation",
  async () => {
    const f = await fixture(),
      p = await f.choose();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const blocked = createSetupStore({
      journalPath: () => f.journal,
      settings: f.native,
      libraryRoot: () => f.library,
      appBase: () => f.app,
      protectedPaths: () => [f.profile],
      schema: async () => schema,
      picker: async () => f.base,
      locality: async () => "local",
      drain: () => gate,
      hasLeases: () => true,
    });
    const choice = await blocked.pick(f.owner, "managed"),
      plan = await blocked.preview(f.owner, {
        target: buildSettingsJson(f.target),
        expected: f.native.read(),
        choices: [{ sourceId: f.source.id, token: choice.token }],
      });
    const waiting = blocked.begin(
      f.owner,
      plan.token,
      f.native.read(),
      { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") },
      plan.digest,
    );
    try {
      expect(() => blocked.assertAvailable()).toThrow(/paused/);
      await expect(blocked.cancel(f.owner, plan.token)).rejects.toThrow(/pending/);
      expect(fs.existsSync(f.journal)).toBe(false);
    } finally {
      release?.();
    }
    await expect(waiting).rejects.toThrow(/active folder scans/);
    expect(fs.existsSync(f.intake)).toBe(false);
    expect(p.token).not.toBe(plan.token);
  },
);
posixSetup(
  "changed draft digest refuses before intent, and protected intakes overlap while sibling prefixes remain distinct",
  async () => {
    const f = await fixture(),
      plan = await f.choose(),
      pre = tree(f.root);
    await expect(
      persistSettings(f.io, { ...f.target, dueDay: 11 }, undefined, undefined, plan),
    ).rejects.toThrow(/changed elsewhere/);
    expect(tree(f.root)).toEqual(pre);
    expect(f.io.get(SETTINGS_JOURNAL)).toBeNull();
    f.select(f.profile);
    const selected = await f.store.pick(f.owner, "managed");
    const unsafe = normalizeConfig({
      ...f.target,
      sources: [{ ...f.source, path: path.join(f.profile, f.unit.archiveRoot) }],
    });
    await expect(
      f.store.preview(f.owner, {
        target: buildSettingsJson(unsafe),
        expected: f.native.read(),
        choices: [{ sourceId: f.source.id, token: selected.token }],
      }),
    ).rejects.toThrow(/overlaps|changed/);
    const oldUnit = newUnit("Old Xcite", "xcite"),
      qa = path.join(f.root, "qa"),
      qa2 = path.join(f.root, "qa2");
    fs.mkdirSync(qa);
    fs.mkdirSync(qa2);
    const oldSource = newSource(oldUnit, qa),
      before = normalizeConfig({ ...f.before, units: [oldUnit], sources: [oldSource] });
    await f.native.write(buildSettingsJson(before), f.native.read());
    const target = normalizeConfig({
      ...before,
      units: [oldUnit, f.unit],
      sources: [oldSource, { ...f.source, path: qa2 }],
    });
    f.select(qa2);
    const sibling = await f.store.pick(f.owner, "existing");
    expect(
      await f.store.preview(f.owner, {
        target: buildSettingsJson(target),
        expected: f.native.read(),
        choices: [{ sourceId: f.source.id, token: sibling.token }],
      }),
    ).toMatchObject({ intakes: [{ path: qa2 }] });
    f.select(qa);
    const ancestor = await f.store.pick(f.owner, "existing");
    const collision = JSON.parse(buildSettingsJson(target));
    expect(collision.Sources).toHaveLength(2);
    collision.Sources[1].Path = qa;
    const preserved = tree(f.root);
    await expect(
      f.store.preview(f.owner, {
        target: JSON.stringify(collision),
        expected: f.native.read(),
        choices: [{ sourceId: f.source.id, token: ancestor.token }],
      }),
    ).rejects.toThrow(/overlaps/);
    expect(tree(f.root)).toEqual(preserved);
  },
);
posixSetup(
  "revokes derived plans when selection is cancelled, enforces selection expiry and never revives begin tokens after reconstruction",
  async () => {
    const f = await fixture(),
      selected = await f.store.pick(f.owner, "managed");
    const request = {
      target: buildSettingsJson(f.target),
      expected: f.native.read(),
      choices: [{ sourceId: f.source.id, token: selected.token }],
    };
    const p = await f.store.preview(f.owner, request),
      pre = tree(f.root),
      local = { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") };
    await f.store.cancel(f.owner, selected.token);
    await expect(
      f.store.begin(f.owner, p.token, request.expected, local, p.digest),
    ).rejects.toThrow(/changed/);
    expect(tree(f.root)).toEqual(pre);
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const picked = await f.store.pick(f.owner, "managed");
      now += 9 * 60 * 1000;
      const fresh = await f.store.preview(f.owner, {
        ...request,
        choices: [{ sourceId: f.source.id, token: picked.token }],
      });
      now += 2 * 60 * 1000;
      await expect(
        f.store.begin(f.owner, fresh.token, request.expected, local, fresh.digest),
      ).rejects.toThrow(/changed/);
      expect(tree(f.root)).toEqual(pre);
    } finally {
      clock.mockRestore();
    }
    const active = await f.choose();
    await f.store.begin(f.owner, active.token, request.expected, local, active.digest);
    const recorded = tree(f.root),
      recreated = f.fresh();
    await expect(
      recreated.begin({}, active.token, request.expected, local, active.digest),
    ).rejects.toThrow(/pending/);
    expect(tree(f.root)).toEqual(recorded);
    const action = await recreated.recover({}, local, active.token);
    expect(action.decision).toBe("pending");
  },
);
it("actual window lifecycle releases retained scan lease on destruction without requiring another IPC call", () => {
  const main = fs.readFileSync(path.resolve("electron/main.cjs"), "utf8");
  const start = main.indexOf("  const clearFolderScan =");
  const end = main.indexOf("  mainWindow = win;", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const body = main.slice(start, end);
  const listeners = new Map<string, () => void>();
  const contents = { on: (event: string, action: () => void) => listeners.set(event, action) };
  const win = { webContents: contents, loadURL: async () => {} },
    leases = new Map([[contents, { id: "synthetic-lease" }]]);
  const lifecycle = main.slice(
    main.indexOf("const requesterEpochs ="),
    main.indexOf('handleAppMessage("ctqa:testFolder"'),
  );
  new Function(
    "win",
    "folderScans",
    "APP_URL",
    "setupStore",
    lifecycle + "\nfunction attach() {\n" + body + "\n}\nattach();",
  )(win, leases, "ctqa://app/", undefined);
  expect(leases.size).toBe(1);
  expect(listeners.has("destroyed")).toBe(true);
  listeners.get("destroyed")!();
  expect(leases.size).toBe(0);
});
it("unsupported directory sync refuses existing-intake preview and begin before journal or tree effects and closes owned handles", async () => {
  const f = await fixture({ mode: "existing" }),
    nativeFs: typeof import("node:fs") = require("node:fs");
  const sync = nativeFs.fsyncSync,
    close = nativeFs.closeSync;
  let refuse = false,
    attempts = 0,
    closed = 0;
  const directories = new Set<number>();
  const syncSpy = vi.spyOn(nativeFs, "fsyncSync").mockImplementation((fd) => {
    if (nativeFs.fstatSync(fd).isDirectory()) {
      if (refuse) {
        attempts++;
        directories.add(fd);
        throw Object.assign(Error("SYNTHETIC_UNSUPPORTED_SYNC"), { code: "EPERM" });
      }
      return; // Injected capability for planning only, not Windows durability proof.
    }
    sync(fd);
  });
  const closeSpy = vi.spyOn(nativeFs, "closeSync").mockImplementation((fd) => {
    if (directories.delete(fd)) closed++;
    close(fd);
  });
  try {
    const plan = await f.choose(),
      before = tree(f.root),
      settings = f.native.read(),
      local = { settings: f.io.get(SETTINGS_KEY), filings: f.io.get("qa-filings") };
    refuse = true;
    await expect(f.choose()).rejects.toThrow(/required directory synchronization/);
    await expect(
      f.store.begin(f.owner, plan.token, settings, local, plan.digest, JSON.stringify(f.target)),
    ).rejects.toThrow(/required directory synchronization/);
    expect(tree(f.root)).toEqual(before);
    expect(f.native.read()).toBe(settings);
    expect(f.io.get("qa-filings")).toBe(local.filings);
    expect(fs.existsSync(f.journal)).toBe(false);
    expect(attempts).toBe(2);
    expect(closed).toBe(attempts);
    expect(directories.size).toBe(0);
    await expect(f.store.availability()).resolves.toBeUndefined();
  } finally {
    syncSpy.mockRestore();
    closeSpy.mockRestore();
  }
});
it("an existing folder on a network share can be chosen, and an unreachable one is refused", async () => {
  const f = await fixture({ mode: "existing" }),
    nativeFs: typeof import("node:fs") = require("node:fs"),
    share = String.raw`\\example-server\QA reports`;
  const read = vi.spyOn(nativeFs.promises, "readdir").mockResolvedValue([]);
  try {
    f.select(share);
    const selected = await f.store.pick(f.owner, "existing");
    expect(selected.path).toBe(path.resolve(share));
    expect(read).toHaveBeenCalledExactlyOnceWith(path.resolve(share));
    await expect(f.store.pick(f.owner, "managed")).rejects.toThrow();
    read.mockRejectedValue(Object.assign(Error("SYNTHETIC_UNREACHABLE"), { code: "ENOENT" }));
    await expect(f.store.pick(f.owner, "existing")).rejects.toThrow("SYNTHETIC_UNREACHABLE");
  } finally {
    read.mockRestore();
  }
});
it("existing picker stays read-only when required directory sync is unavailable and preview retains all state", async () => {
  const f = await fixture({ mode: "existing" }),
    nativeFs: typeof import("node:fs") = require("node:fs");
  const before = tree(f.root),
    saved = f.native.read(),
    local = [...f.state],
    sync = nativeFs.fsyncSync;
  const spy = vi.spyOn(nativeFs, "fsyncSync").mockImplementation((fd) => {
    if (nativeFs.fstatSync(fd).isDirectory())
      throw Object.assign(Error("SYNTHETIC_UNAVAILABLE_DIRECTORY_SYNC"), { code: "EPERM" });
    sync(fd);
  });
  try {
    const selected = await f.store.pick(f.owner, "existing");
    expect(selected.path).toBe(f.existing);
    expect(tree(f.root)).toEqual(before);
    await expect(
      f.store.preview(f.owner, {
        target: buildSettingsJson(f.target),
        expected: saved,
        choices: [{ sourceId: f.source.id, token: selected.token }],
      }),
    ).rejects.toThrow(/required directory synchronization/);
    expect(tree(f.root)).toEqual(before);
    expect(f.native.read()).toBe(saved);
    expect([...f.state]).toEqual(local);
    expect(fs.existsSync(f.journal)).toBe(false);
    await expect(f.store.availability()).resolves.toBeUndefined();
  } finally {
    spy.mockRestore();
  }
});
