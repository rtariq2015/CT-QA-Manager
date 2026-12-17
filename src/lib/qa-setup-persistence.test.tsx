import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QaProvider, useQa } from "./qa-store";
import {
  DEFAULT,
  SETTINGS_KEY,
  buildSettingsJson,
  normalizeConfig,
  parseSettingsJson,
  type UnitConfig,
} from "./qa-settings";
import {
  persistSettings,
  recoverSettings,
  browserSettingsLock,
  type SettingsIO,
} from "./qa-settings-transaction";
import { pauseImports, captureImport, importsReady } from "./qa-import-gate";
import { newUnit, newSource } from "./qa-identity";
import { settingsBaseToken, createSetupDraft, editSetupDraft } from "./qa-setup";
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
it("accepts equivalent source field order across local JSON and native Settings.json", async () => {
  const unit = newUnit("Synthetic order", "xcite"),
    config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [unit],
      sources: [newSource(unit, "/synthetic/order")],
      assignments: {},
    });
  const data = new Map([[SETTINGS_KEY, JSON.stringify(config)]]);
  let native = buildSettingsJson(config);
  const io: SettingsIO = {
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      data.set(k, v);
    },
    remove: (k) => {
      data.delete(k);
    },
    readNative: async () => native,
    writeNative: async (text) => {
      native = text!;
    },
  };
  await expect(
    persistSettings(io, { ...config, dueDay: 21 }, undefined, { base: settingsBaseToken(config) }),
  ).resolves.toMatchObject({ dueDay: 21 });
  expect(JSON.parse(data.get(SETTINGS_KEY)!).dueDay).toBe(21);
});
it("rejects a stale explicit provider base before settings/native writes", async () => {
  const config = normalizeConfig({ ...DEFAULT, sources: [] });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  const h = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(h.result.current.settingsReady).toBe(true));
  const writes = vi.spyOn(Storage.prototype, "setItem");
  let error: unknown;
  await act(async () => {
    try {
      await h.result.current.saveConfig({ ...config, dueDay: 21 }, undefined, "stale-base");
    } catch (e) {
      error = e;
    }
  });
  expect(error).toBeInstanceOf(Error);
  expect(writes).not.toHaveBeenCalled();
  expect(h.result.current.config.dueDay).toBe(config.dueDay);
});
it("rechecks the expected base after a drained import before local/native commit", async () => {
  const config = normalizeConfig({ ...DEFAULT, sources: [] });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  let native = buildSettingsJson(config);
  const compare = vi.fn(async (_expected: string | null, next: string | null) => {
    native = next!;
  });
  Object.assign(window, {
    ctqaDesktop: {
      readSettings: async () => native,
      compareSettings: compare,
      listCatalog: async () => [],
      listFailedImports: async () => [],
    },
  });
  const h = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(h.result.current.catalogReadyForScan).toBe(true));
  const lease = captureImport();
  const pending = h.result.current
    .saveConfig({ ...config, dueDay: 21 }, undefined, settingsBaseToken(config))
    .catch((error) => error);
  const external = normalizeConfig({ ...config, dueDay: 24 });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(external));
  const writes = vi.spyOn(Storage.prototype, "setItem");
  compare.mockClear();
  let result: unknown;
  await act(async () => {
    lease.release();
    result = await pending;
  });
  expect(result).toBeInstanceOf(Error);
  expect(writes).not.toHaveBeenCalled();
  expect(compare).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).dueDay).toBe(24);
  expect(h.result.current.reloadRequired).toBe(true);
  expect(h.result.current.settingsReady).toBe(false);
  expect(importsReady()).toBe(false);
});
function comparisonConfig(): UnitConfig {
  const a = newUnit("Synthetic A", "xcite"),
    b = newUnit("Synthetic B", "xcite");
  return normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [a, b],
    sources: [newSource(a, "/synthetic/a"), newSource(b, "/synthetic/b")],
    assignments: {},
  });
}
it("compares missing/empty wire defaults without mutation and retains local stored usernames", () => {
  const config = comparisonConfig(),
    before = JSON.stringify(config);
  const empty = normalizeConfig({
    ...config,
    sources: config.sources.map((source) => ({ ...source, user: "", credentialTarget: "" })),
  });
  expect(settingsBaseToken(config)).toBe(settingsBaseToken(empty));
  expect(settingsBaseToken(config)).toBe(
    settingsBaseToken(parseSettingsJson(buildSettingsJson(config))),
  );
  const named = normalizeConfig({
    ...config,
    sources: config.sources.map((source) => ({ ...source, user: "000-Domain\\Name " })),
  });
  const parsed = parseSettingsJson(buildSettingsJson(named));
  expect(parsed.sources[0]?.user).toBe("000-Domain\\Name ");
  expect(settingsBaseToken(named)).toBe(settingsBaseToken(parsed));
  expect(JSON.stringify(config)).toBe(before);
});
it("migrates legacy credential defaults before token projection", () => {
  const legacy = {
    sources: [
      {
        name: "Synthetic legacy",
        path: "\\\\synthetic\\share",
        kind: "network" as const,
        scanner: "xcite" as const,
      },
    ],
    dueDay: 10,
    days: "every" as const,
    sync: "launch" as const,
  };
  const migrated = normalizeConfig(legacy);
  expect(migrated.sources[0]?.credentialTarget).toBe("CTQA:Synthetic legacy");
  expect(settingsBaseToken(legacy)).toBe(settingsBaseToken(migrated));
  const empty = normalizeConfig({
    ...migrated,
    sources: migrated.sources.map((source) => ({ ...source, credentialTarget: "" })),
  });
  expect(settingsBaseToken(migrated)).not.toBe(settingsBaseToken(empty));
});
it.each(["user", "credentialTarget"] as const)(
  "preserves invalid null %s in editable drafts without accepting it as empty",
  (field) => {
    const config = comparisonConfig(),
      before = JSON.stringify(config),
      draft = createSetupDraft(config);
    const sources = config.sources.map((source, i) =>
      i === 0 ? { ...source, [field]: null } : source,
    ) as unknown as UnitConfig["sources"];
    const edited = editSetupDraft(draft, { sources });
    expect(edited.dirty).toBe(true);
    expect(edited.value.sources[0]?.[field]).toBeNull();
    expect(() => settingsBaseToken(edited.value)).toThrow();
    const repaired = editSetupDraft(edited, { sources: config.sources });
    expect(repaired.dirty).toBe(false);
    expect(JSON.stringify(config)).toBe(before);
  },
);
it.each([
  "account",
  "account-case",
  "account-space",
  "target",
  "path",
  "binding",
  "serial",
  "system",
  "unit-id",
  "assignment",
  "units-order",
  "sources-order",
  "retired-false",
  "provisional-false",
  "empty-serial",
])("preserves genuine %s distinctions", (variant) => {
  const original = comparisonConfig();
  original.sources[0]!.user = "000-Name";
  const changed = JSON.parse(JSON.stringify(original)) as UnitConfig;
  switch (variant) {
    case "account":
      changed.sources[0]!.user = "001-Name";
      break;
    case "account-case":
      changed.sources[0]!.user = "000-name";
      break;
    case "account-space":
      changed.sources[0]!.user = "000-Name ";
      break;
    case "target":
      changed.sources[0]!.credentialTarget = "synthetic-target";
      break;
    case "path":
      changed.sources[0]!.path = "/synthetic/changed";
      break;
    case "binding":
      changed.sources[0]!.bindingRevision = 2;
      break;
    case "serial":
      changed.units[0]!.serial = "000-Serial";
      break;
    case "system":
      changed.units[0]!.systemId = "000-System";
      break;
    case "unit-id": {
      const replacement = newUnit("Synthetic A", "xcite");
      changed.units[0] = replacement;
      changed.sources[0]!.unitId = replacement.id;
      break;
    }
    case "assignment":
      changed.assignments["synthetic-report"] = {
        unitId: changed.units[0]!.id,
        model: "xcite",
        basis: "operator",
      };
      break;
    case "units-order":
      changed.units.reverse();
      break;
    case "sources-order":
      changed.sources.reverse();
      break;
    case "retired-false":
      changed.units[0]!.retired = false;
      break;
    case "provisional-false":
      changed.units[0]!.provisional = false;
      break;
    case "empty-serial":
      changed.units[0]!.serial = "";
      break;
  }
  if (["serial", "system"].includes(variant)) {
    // v3 aliases cannot become a second writable identifier authority.
    expect(() => settingsBaseToken(changed)).toThrow(/compatibility/);
  } else expect(settingsBaseToken(changed)).not.toBe(settingsBaseToken(original));
});
it("independent transaction queues use one shared lock adapter rather than their module-local queue", async () => {
  vi.resetModules();
  const first = await import("./qa-settings-transaction");
  vi.resetModules();
  const second = await import("./qa-settings-transaction");
  expect(first.persistSettings).not.toBe(second.persistSettings);
  const config = normalizeConfig({ ...DEFAULT, sources: [] }),
    data = new Map([[SETTINGS_KEY, JSON.stringify(config)]]);
  let native = buildSettingsJson(config),
    release!: () => void,
    started!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    entered = new Promise<void>((resolve) => {
      started = resolve;
    });
  let tail: Promise<unknown> = Promise.resolve();
  let requests = 0;
  function lock<T>(action: () => Promise<T>): Promise<T> {
    requests++;
    const run = tail.then(action);
    tail = run.catch(() => {});
    return run;
  }
  const io: SettingsIO = {
    get: (key) => data.get(key) ?? null,
    set: (key, value) => {
      data.set(key, value);
    },
    remove: (key) => {
      data.delete(key);
    },
    readNative: async () => native,
    writeNative: async (text) => {
      started();
      await gate;
      native = text!;
    },
    lock,
  };
  const a = first.persistSettings(io, { ...config, dueDay: 17 }, undefined, {
    base: settingsBaseToken(config),
  });
  await entered;
  const read = vi.fn(async () => native),
    write = vi.fn();
  let settled = false;
  const b = second
    .persistSettings(
      { ...io, readNative: read, set: write },
      { ...config, dueDay: 18 },
      undefined,
      { base: settingsBaseToken(config) },
    )
    .then(
      (value) => {
        settled = true;
        return value;
      },
      (error) => {
        settled = true;
        return error;
      },
    );
  await waitFor(() => expect(requests).toBe(2));
  expect(read).not.toHaveBeenCalled();
  expect(settled).toBe(false);
  release();
  await a;
  expect(await b).toBeInstanceOf(Error);
  expect(write).not.toHaveBeenCalled();
  expect(JSON.parse(data.get(SETTINGS_KEY)!).dueDay).toBe(17);
});
it("transaction rejects changed native settings before publishing a local journal", async () => {
  const config = normalizeConfig({ ...DEFAULT, sources: [] }),
    data = new Map([[SETTINGS_KEY, JSON.stringify(config)]]),
    set = vi.fn((key: string, value: string) => {
      data.set(key, value);
    });
  const io: SettingsIO = {
    get: (k) => data.get(k) ?? null,
    set,
    remove: (k) => {
      data.delete(k);
    },
    readNative: async () => buildSettingsJson({ ...config, dueDay: 23 }),
    writeNative: vi.fn(),
  };
  await expect(
    persistSettings(io, { ...config, dueDay: 21 }, undefined, { base: settingsBaseToken(config) }),
  ).rejects.toThrow();
  expect(set).not.toHaveBeenCalled();
  expect(io.writeNative).not.toHaveBeenCalled();
});
it("serializes saves and recovery at the shared boundary and refuses the queued stale save", async () => {
  const request = vi.spyOn(navigator.locks, "request");
  const config = normalizeConfig({ ...DEFAULT, sources: [] }),
    base = JSON.stringify(config),
    data = new Map([
      [SETTINGS_KEY, base],
      ["qa-filings", '{"r42":"Monthly","__proto__":"Other"}'],
    ]);
  let native = buildSettingsJson(config),
    release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = vi.fn(async (text: string | null) => {
    await gate;
    native = text!;
  });
  const io: SettingsIO = {
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      data.set(k, v);
    },
    remove: (k) => {
      data.delete(k);
    },
    readNative: async () => native,
    writeNative: write,
    lock: browserSettingsLock,
  };
  const first = persistSettings(io, { ...config, dueDay: 17 }, undefined, {
    base: settingsBaseToken(config),
  });
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const second = persistSettings(io, { ...config, dueDay: 18 }, undefined, {
    base: settingsBaseToken(config),
  }).catch((error) => error);
  let recovered = false;
  const recovery = recoverSettings(io).then(() => {
    recovered = true;
  });
  await Promise.resolve();
  expect(recovered).toBe(false);
  expect(write).toHaveBeenCalledTimes(1);
  release();
  await first;
  expect(await second).toBeInstanceOf(Error);
  await recovery;
  expect(JSON.parse(data.get(SETTINGS_KEY)!).dueDay).toBe(17);
  expect(data.get("qa-filings")).toBe('{"r42":"Monthly","__proto__":"Other"}');
  expect(write).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenCalledWith(
    "ctqa-settings-v2",
    { mode: "exclusive" },
    expect.any(Function),
  );
});
it("uses exact native CAS through the provider on a successful expected-base save", async () => {
  const config = normalizeConfig({ ...DEFAULT, sources: [] });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  localStorage.setItem("qa-filings", '{"r42":"Other"}');
  let native = buildSettingsJson(config);
  const compare = vi.fn(async (expected: string | null, next: string | null) => {
    if (expected !== native) throw Error("SYNTHETIC CAS mismatch");
    native = next!;
  });
  Object.assign(window, {
    ctqaDesktop: {
      readSettings: async () => native,
      compareSettings: compare,
      listCatalog: async () => [],
      listFailedImports: async () => [],
    },
  });
  const h = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(h.result.current.settingsReady).toBe(true));
  const before = native;
  await act(async () => {
    await h.result.current.saveConfig(
      { ...config, dueDay: 20 },
      undefined,
      settingsBaseToken(config),
    );
  });
  expect(compare).toHaveBeenCalledWith(before, buildSettingsJson({ ...config, dueDay: 20 }));
  expect(h.result.current.config.dueDay).toBe(20);
  expect(localStorage.getItem("qa-filings")).toBe('{"r42":"Other"}');
});
it("fails safely with visible recovery when same-origin locking is unavailable, including desktop adapters", async () => {
  const original = navigator.locks;
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  const compare = vi.fn();
  Object.assign(window, {
    ctqaDesktop: {
      readSettings: async () => null,
      compareSettings: compare,
      listCatalog: async () => [],
      listFailedImports: async () => [],
    },
  });
  const writes = vi.spyOn(Storage.prototype, "setItem");
  try {
    const h = renderHook(() => useQa(), { wrapper });
    await waitFor(() =>
      expect(h.result.current.startupError).toContain("Safe settings locking is unavailable"),
    );
    expect(h.result.current.settingsReady).toBe(false);
    expect(compare).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(navigator, "locks", { configurable: true, value: original });
  }
});
