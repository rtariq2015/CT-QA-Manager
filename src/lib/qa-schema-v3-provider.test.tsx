import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { QaProvider, useQa } from "./qa-store";
import { newUnit, newSource, reconcileConfig, effectiveIdentity } from "./qa-identity";
import { normalizeConfig, buildSettingsJson, parseSettingsJson, SETTINGS_KEY } from "./qa-settings";
import { persistSettings, SETTINGS_JOURNAL, type SettingsIO } from "./qa-settings-transaction";
import {
  addSetupScanner,
  createSetupDraft,
  editSetupIdentifier,
  settingsBaseToken,
} from "./qa-setup";
import { fromSettingsJson } from "../../electron/unit-schema.mjs";
import { parseSiemensPages } from "./qa-parser";
import { pauseImports, importsReady } from "./qa-import-gate";
const { createSettingsStore } = createRequire(import.meta.url)("../../electron/settings-store.cjs");
const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});

const provisionalConfig = (model?: "xcite" | "drive") => {
  const { model: _model, ...unit } = newUnit("Synthetic provisional", "xcite");
  return normalizeConfig({
    schemaVersion: 3,
    units: [{ ...unit, provisional: true, ...(model ? { model } : {}) }],
    sources: [],
    assignments: {},
    identifierMappings: [],
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
};
it.each(["model-only-unknown", "model-only-different", "confirmation-only"])(
  "actual native %s transition permits exact compensation after local failure",
  async (phase) => {
    const directory = mkdtempSync(join(tmpdir(), "ctqa03b-provisional-")),
      file = join(directory, "Settings.json");
    try {
      const before = provisionalConfig(
        phase === "model-only-unknown"
          ? undefined
          : phase === "confirmation-only"
            ? "drive"
            : "xcite",
      );
      const target = normalizeConfig({
        ...before,
        units: before.units.map((u) => ({
          ...u,
          model: "drive",
          provisional: phase !== "confirmation-only",
        })),
      });
      expect(reconcileConfig(before, target, [])).toEqual(target);
      const nativeBefore = buildSettingsJson(before),
        nativeTarget = buildSettingsJson(target);
      const store = createSettingsStore(
        () => file,
        async (text: string) => fromSettingsJson(text),
      );
      await store.write(nativeBefore, null);
      const filings = '{"r42":"Monthly","__proto__":"Other"}',
        localBefore = JSON.stringify(before);
      const data = new Map([
        [SETTINGS_KEY, localBefore],
        ["qa-filings", filings],
      ]);
      const writes: { expected: string | null; next: string | null }[] = [];
      let failed = false,
        observedTarget = false;
      const io: SettingsIO = {
        get: (key) => data.get(key) ?? null,
        set: (key, value) => {
          if (key === SETTINGS_KEY && !failed) {
            failed = true;
            observedTarget = readFileSync(file, "utf8") === nativeTarget;
            throw Error("Synthetic local quota after native transition");
          }
          data.set(key, value);
        },
        remove: (key) => {
          data.delete(key);
        },
        readNative: async () => store.read(),
        writeNative: async (next, expected) => {
          writes.push({ next, expected });
          await store.write(next, expected);
        },
      };
      await expect(
        persistSettings(io, target, undefined, { base: settingsBaseToken(before) }),
      ).rejects.toMatchObject({ recovered: true });
      expect(observedTarget).toBe(true);
      expect(writes).toEqual([
        { expected: nativeBefore, next: nativeTarget },
        { expected: nativeTarget, next: nativeBefore },
      ]);
      expect(readFileSync(file, "utf8")).toBe(nativeBefore);
      expect(data.get(SETTINGS_KEY)).toBe(localBefore);
      expect(data.get("qa-filings")).toBe(filings);
      expect(data.has(SETTINGS_JOURNAL)).toBe(false);
      expect(parseSettingsJson(store.read())).toEqual(before);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
it.each([undefined, "xcite"] as const)(
  "accepts explicit provisional model %s selection plus confirmation in one native publication",
  async (model) => {
    const directory = mkdtempSync(join(tmpdir(), "ctqa03b-two-saves-")),
      file = join(directory, "Settings.json");
    try {
      const before = provisionalConfig(model),
        nativeBefore = buildSettingsJson(before);
      const target = normalizeConfig({
        ...before,
        units: before.units.map((u) => ({ ...u, model: "drive", provisional: false })),
      });
      const reconciled = reconcileConfig(before, target, []);
      expect(reconciled.units[0]?.id).toBe(before.units[0]?.id);
      expect(reconciled.units[0]?.archiveRoot).toBe(before.units[0]?.archiveRoot);
      expect(reconciled.assignments).toEqual(before.assignments);
      const store = createSettingsStore(
        () => file,
        async (text: string) => fromSettingsJson(text),
      );
      await store.write(nativeBefore, null);
      const text = buildSettingsJson(reconciled);
      await store.write(text, nativeBefore);
      expect(readFileSync(file, "utf8")).toBe(text);
      expect(() =>
        reconcileConfig(
          reconciled,
          { ...reconciled, units: reconciled.units.map((unit) => ({ ...unit, model: "xcite" })) },
          [],
        ),
      ).toThrow(/immutable/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it.each(["X", "Z"])(
  "real-provider startup assignment against authoritative mappings accepts X and refuses incompatible %s",
  async (printed) => {
    const directory = mkdtempSync(join(tmpdir(), "ctqa03b-startup-map-")),
      file = join(directory, "Settings.json");
    try {
      const a = newUnit("Synthetic A", "drive"),
        b = newUnit("Synthetic B", "drive");
      const mapping = (unitId: string, value: string, revision: number) => ({
        id: `mapping-${crypto.randomUUID()}`,
        revision,
        unitId,
        model: "drive",
        kind: "serial",
        value,
        status: "active",
        provenance: { kind: "operator-entered", confirmedAt: "2026-12-15T12:00:00.000Z" },
      });
      const c = normalizeConfig({
        schemaVersion: 3,
        units: [a, b],
        sources: [],
        assignments: { r42: { unitId: a.id, model: "drive", basis: "operator" } },
        identifierMappings: [mapping(a.id, "X", 1), mapping(a.id, "Y", 2), mapping(b.id, "X", 1)],
        dueDay: 10,
        days: "every",
        sync: "launch",
      });
      expect(c.units[0]).not.toHaveProperty("serial");
      expect(c.units[1]).toHaveProperty("serial", "X");
      const report = {
        ...parseSiemensPages(
          [
            {
              page: 1,
              lines: [
                "Product Name SOMATOM Drive",
                "2026-12-15 07:05:14",
                "Quality Daily Noise",
                "Test Results NOT OK",
              ],
            },
          ],
          "synthetic-startup.pdf",
          1,
        ),
        id: "r42",
        identity: {
          state: "unassigned" as const,
          printed: [{ kind: "serial" as const, value: printed, page: 1 }],
        },
      };
      expect(report.printedStatus).toBe("NOT OK");
      const originalReport = JSON.stringify(report),
        nativeBefore = buildSettingsJson(c),
        localBefore = JSON.stringify(c),
        filings = '{"r42":"Monthly","__proto__":"Other"}';
      const store = createSettingsStore(
        () => file,
        async (text: string) => fromSettingsJson(text),
      );
      await store.write(nativeBefore, null);
      const nativeWrites: unknown[] = [];
      Object.assign(window, {
        ctqaDesktop: {
          readSettings: async () => store.read(),
          compareSettings: async (expected: string | null, next: string | null) => {
            nativeWrites.push({ expected, next });
            await store.write(next, expected);
          },
          listCatalog: async () => [report],
          listFailedImports: async () => [],
        },
      });
      localStorage.setItem(SETTINGS_KEY, localBefore);
      localStorage.setItem("qa-filings", filings);
      const hook = renderHook(() => useQa(), { wrapper });
      if (printed === "X") {
        await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
        expect(hook.result.current.startupError).toBeNull();
        expect(importsReady()).toBe(true);
        expect(hook.result.current.config.assignments).toEqual(c.assignments);
        const loaded = hook.result.current.reports.find((r) => r.id === "r42");
        expect(loaded).toMatchObject({ printedStatus: "NOT OK", type: "Monthly" });
        expect(loaded && effectiveIdentity(loaded, hook.result.current.config)).toMatchObject({
          state: "assigned",
          unitId: a.id,
          basis: "operator",
        });
      } else {
        await waitFor(() =>
          expect(hook.result.current.startupError).toMatch(/contradict|different/i),
        );
        expect(hook.result.current.settingsReady).toBe(false);
        expect(hook.result.current.catalogReadyForScan).toBe(false);
        expect(importsReady()).toBe(false);
        expect(nativeWrites).toEqual([]);
      }
      expect(readFileSync(file, "utf8")).toBe(nativeBefore);
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(localBefore);
      expect(localStorage.getItem("qa-filings")).toBe(filings);
      expect(JSON.stringify(report)).toBe(originalReport);
    } finally {
      cleanup();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
const initial = () => {
  const unit = newUnit("Synthetic mapping history", "drive", "000-D");
  return parseSettingsJson(
    buildSettingsJson(
      normalizeConfig({
        schemaVersion: 2,
        units: [unit],
        sources: [newSource(unit, "/synthetic/existing")],
        assignments: { r42: { unitId: unit.id, model: "drive", basis: "operator" } },
        dueDay: 10,
        days: "every",
        sync: "launch",
      }),
    ),
  );
};
it("restores exact native/local/filing preimages after native mapping append and local write failure", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ctqa03b-compensation-")),
    file = join(directory, "Settings.json");
  try {
    const c = initial(),
      native = buildSettingsJson(c),
      filings = '{"r42":"Monthly","__proto__":"Other"}';
    const store = createSettingsStore(
      () => file,
      async (text: string) => fromSettingsJson(text),
    );
    await store.write(native, null);
    let draft = addSetupScanner(
      createSetupDraft(c),
      "New physical Xcite",
      "xcite",
      "/synthetic/new",
      "local",
      "001-X",
    );
    draft = editSetupIdentifier(draft, c.units[0]!.id, "serial", "000-REPLACEMENT");
    const target = normalizeConfig(draft.value);
    const data = new Map([
      [SETTINGS_KEY, JSON.stringify(c)],
      ["qa-filings", filings],
    ]);
    let failed = false,
      nativeAppended = false;
    const io: SettingsIO = {
      get: (key) => data.get(key) ?? null,
      set: (key, value) => {
        if (key === SETTINGS_KEY && !failed) {
          failed = true;
          const written = parseSettingsJson(readFileSync(file, "utf8"));
          nativeAppended = written.units.length === 2 && written.identifierMappings.length === 3;
          throw Error("Synthetic local quota");
        }
        data.set(key, value);
      },
      remove: (key) => {
        data.delete(key);
      },
      readNative: async () => store.read(),
      writeNative: (text, expected) => store.write(text, expected),
    };
    await expect(
      persistSettings(io, target, undefined, { base: settingsBaseToken(c) }),
    ).rejects.toMatchObject({ recovered: true });
    expect(nativeAppended).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(native);
    expect(data.get(SETTINGS_KEY)).toBe(JSON.stringify(c));
    expect(data.get("qa-filings")).toBe(filings);
    expect(data.has(SETTINGS_JOURNAL)).toBe(false);
    expect(parseSettingsJson(store.read())).toEqual(c);
    expect(c.units).toHaveLength(1);
    expect(c.identifierMappings[0]!.status).toBe("active");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
it("ordinary real-provider omission retains mapping tombstones/provenance and preserves assignment/printed outcome", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ctqa03b-provider-")),
    file = join(directory, "Settings.json");
  try {
    const c = initial(),
      native = buildSettingsJson(c),
      filings = '{"r42":"Monthly","__proto__":"Other"}';
    const report = {
      ...parseSiemensPages(
        [
          {
            page: 1,
            lines: [
              "Product Name SOMATOM Drive",
              "2026-12-15 07:05:14",
              "Quality Daily Noise",
              "Test Results NOT OK",
            ],
          },
        ],
        "synthetic-original.pdf",
        1,
      ),
      id: "r42",
      identity: {
        state: "assigned" as const,
        unitId: c.units[0]!.id,
        archiveRoot: c.units[0]!.archiveRoot,
        printed: [{ kind: "serial" as const, value: "000-D", page: 1 }],
      },
    };
    const original = JSON.stringify(report);
    expect(report.printedStatus).toBe("NOT OK");
    const store = createSettingsStore(
      () => file,
      async (text: string) => fromSettingsJson(text),
    );
    await store.write(native, null);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(c));
    localStorage.setItem("qa-filings", filings);
    Object.assign(window, {
      ctqaDesktop: {
        readSettings: async () => store.read(),
        compareSettings: (expected: string | null, next: string | null) =>
          store.write(next, expected),
        listCatalog: async () => [report],
        listFailedImports: async () => [],
      },
    });
    const hook = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
    const omitted = {
      ...c,
      units: c.units.map(({ serial: _serial, ...u }) => u),
      identifierMappings: [],
    };
    await act(async () => {
      await hook.result.current.saveConfig(omitted, undefined, settingsBaseToken(c));
    });
    const stored = parseSettingsJson(readFileSync(file, "utf8"));
    expect(stored.identifierMappings).toEqual(
      c.identifierMappings.map((m) => ({ ...m, status: "retired" })),
    );
    expect(hook.result.current.config.identifierMappings).toEqual(stored.identifierMappings);
    expect(stored.assignments).toEqual(c.assignments);
    expect(stored.units[0]!.id).toBe(c.units[0]!.id);
    expect(stored.units[0]!.archiveRoot).toBe(c.units[0]!.archiveRoot);
    expect(localStorage.getItem("qa-filings")).toBe(filings);
    expect(hook.result.current.reports.find((r) => r.id === "r42")).toMatchObject({
      printedStatus: "NOT OK",
      type: "Monthly",
      fileName: "synthetic-original.pdf",
    });
    expect(JSON.stringify(report)).toBe(original);
    const before = readFileSync(file, "utf8");
    const changed = editSetupIdentifier(
      createSetupDraft(hook.result.current.config),
      c.units[0]!.id,
      "serial",
      "CONTRADICTS",
    );
    let failure: unknown;
    await act(async () => {
      try {
        await hook.result.current.saveConfig(changed.value);
      } catch (error) {
        failure = error;
      }
    });
    expect(failure).toBeInstanceOf(Error);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(localStorage.getItem("qa-filings")).toBe(filings);
  } finally {
    cleanup();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("combined changed-model confirmation retains exact evidence and pauses provider when local persistence and immutable-model compensation fail", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ctqa-simple-model-pause-"));
  const file = join(directory, "Settings.json");
  let observer: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const before = provisionalConfig("xcite"),
      localBefore = JSON.stringify(before),
      nativeBefore = buildSettingsJson(before);
    const target = normalizeConfig({
      ...before,
      units: before.units.map((unit) => ({ ...unit, model: "drive", provisional: false })),
    });
    const nativeTarget = buildSettingsJson(target),
      filings = '{"r42":"Monthly","__proto__":"Other"}';
    const store = createSettingsStore(
      () => file,
      async (text: string) => fromSettingsJson(text),
    );
    await store.write(nativeBefore, null);
    Object.assign(window, {
      ctqaDesktop: {
        readSettings: async () => store.read(),
        compareSettings: async (expected: string | null, next: string | null) =>
          store.write(next, expected),
        listCatalog: async () => [],
        listFailedImports: async () => [],
      },
    });
    localStorage.setItem(SETTINGS_KEY, localBefore);
    localStorage.setItem("qa-filings", filings);
    const hook = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(hook.result.current.catalogReadyForScan).toBe(true));
    const intrinsic = Storage.prototype.setItem;
    observer = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === SETTINGS_KEY && JSON.parse(value).units?.[0]?.provisional === false)
        throw Error("Synthetic local persistence refusal");
      return intrinsic.call(this, key, value);
    });
    await act(async () => {
      await expect(hook.result.current.saveConfig(target)).rejects.toMatchObject({
        recovered: false,
      });
    });
    expect(readFileSync(file, "utf8")).toBe(nativeTarget);
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(localBefore);
    expect(localStorage.getItem("qa-filings")).toBe(filings);
    const evidence = localStorage.getItem(SETTINGS_JOURNAL)!;
    expect(JSON.parse(evidence)).toMatchObject({
      version: 2,
      pre: { settings: localBefore, native: nativeBefore, filings },
      written: nativeTarget,
    });
    expect(hook.result.current.config).toEqual(before);
    expect(hook.result.current.startupError).toMatch(/rollback failed.*retained preimage/);
    expect(hook.result.current.settingsReady).toBe(false);
    expect(hook.result.current.catalogReadyForScan).toBe(false);
    expect(importsReady()).toBe(false);
    await act(async () => {
      await expect(hook.result.current.saveConfig(before)).rejects.toThrow();
    });
    expect(localStorage.getItem(SETTINGS_JOURNAL)).toBe(evidence);
    observer.mockRestore();
    observer = undefined;
    hook.unmount();
    const restarted = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(restarted.result.current.startupError).toBeTruthy());
    expect(restarted.result.current.settingsReady).toBe(false);
    expect(localStorage.getItem(SETTINGS_JOURNAL)).toBe(evidence);
    expect(readFileSync(file, "utf8")).toBe(nativeTarget);
  } finally {
    observer?.mockRestore();
    cleanup();
    rmSync(directory, { recursive: true, force: true });
  }
});
