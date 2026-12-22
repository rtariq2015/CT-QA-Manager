import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createElement, type ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import * as schema from "../../electron/unit-schema.mjs";
import { nativeCaptureHarness } from "@/test/native-capture-harness";
import { DEFAULT, buildSettingsJson, normalizeConfig, SETTINGS_KEY } from "./qa-settings";
import { recoverSettings, SETTINGS_JOURNAL, type SettingsIO } from "./qa-settings-transaction";
import { QaProvider, useQa } from "./qa-store";
import { pauseImports } from "./qa-import-gate";

const require = createRequire(import.meta.url);
const nativeFs: typeof import("node:fs") = require("node:fs");
const { createFolderPicker } = require("../../electron/folder-picker.cjs");
const { createSettingsStore } = require("../../electron/settings-store.cjs");
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QaProvider, null, children);
const roots: string[] = [];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function tree(root: string) {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .map((item) => {
      const file = path.join(item.parentPath, item.name);
      return [file, item.isFile() ? fs.readFileSync(file, "utf8") : "folder"];
    })
    .sort();
}
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "ctqa-picker-")));
  roots.push(root);
  const intake = path.join(root, "intake"),
    journal = path.join(root, "ctqa-setup-journal.json"),
    picker = vi.fn(async (): Promise<string | null> => intake);
  fs.mkdirSync(intake);
  fs.writeFileSync(path.join(intake, "sentinel.txt"), "synthetic reports stay unchanged");
  return {
    root,
    intake,
    journal,
    picker,
    store: createFolderPicker({ journalPath: () => journal, picker }),
    requester: { check: vi.fn() },
  };
}
const config = normalizeConfig({ ...DEFAULT, sources: [] });

it("returns the chosen existing folder and changes nothing on disk", async () => {
  const f = fixture(),
    before = tree(f.root);
  expect(await f.store.pick(f.requester)).toBe(f.intake);
  f.picker.mockResolvedValue(null);
  expect(await f.store.pick(f.requester)).toBeNull();
  for (const wrong of ["missing", path.join("intake", "sentinel.txt")]) {
    f.picker.mockResolvedValue(path.join(f.root, wrong));
    await expect(f.store.pick(f.requester)).rejects.toThrow();
  }
  f.picker.mockResolvedValue("intake");
  await expect(f.store.pick(f.requester)).rejects.toThrow(/could not be verified/);
  expect(tree(f.root)).toEqual(before);
});
it.skipIf(process.platform === "win32")("refuses a folder reached through a link", async () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.intake, "inner"));
  fs.symlinkSync(f.intake, path.join(f.root, "alias"), "dir");
  for (const linked of ["alias", path.join("alias", "inner")]) {
    f.picker.mockResolvedValue(path.join(f.root, linked));
    await expect(f.store.pick(f.requester)).rejects.toThrow(/Aliased/);
  }
});
it("accepts a folder on a network share, and refuses one that cannot be reached", async () => {
  const f = fixture(),
    share = String.raw`\\example-server\QA reports`,
    read = vi.spyOn(nativeFs.promises, "readdir").mockResolvedValue([]);
  f.picker.mockResolvedValue(share);
  expect(await f.store.pick(f.requester)).toBe(path.resolve(share));
  expect(read).toHaveBeenCalledExactlyOnceWith(path.resolve(share));
  read.mockRejectedValue(Object.assign(Error("SYNTHETIC_UNREACHABLE"), { code: "ENOENT" }));
  await expect(f.store.pick(f.requester)).rejects.toThrow("SYNTHETIC_UNREACHABLE");
});
it.each(["the dialog", "a slow network folder"])(
  "gives no folder to a window that went away during %s",
  async (during) => {
    const f = fixture(),
      gone = () =>
        f.requester.check.mockImplementation(() => {
          throw Error("SYNTHETIC requester changed");
        });
    if (during === "the dialog")
      f.picker.mockImplementation(async () => {
        gone();
        return f.intake;
      });
    else {
      f.picker.mockResolvedValue(String.raw`\\example-server\QA reports`);
      vi.spyOn(nativeFs.promises, "readdir").mockImplementation((async () => {
        gone();
        return [];
      }) as unknown as typeof nativeFs.promises.readdir);
    }
    await expect(f.store.pick(f.requester)).rejects.toThrow("requester changed");
  },
);
it("an unfinished folder setup from an earlier version pauses everything and is left as it is", async () => {
  const f = fixture();
  expect(f.store.assertAvailable()).toBeUndefined();
  fs.writeFileSync(f.journal, "{unreadable, kept for recovery");
  const before = tree(f.root);
  expect(() => f.store.assertAvailable()).toThrow(/unfinished folder setup/);
  await expect(f.store.pick(f.requester)).rejects.toThrow(/stay paused/);
  expect(f.picker).not.toHaveBeenCalled();
  expect(tree(f.root)).toEqual(before);
  fs.rmSync(f.journal);
  // A location that cannot be checked is not the same as a clean one.
  vi.spyOn(nativeFs, "lstatSync").mockImplementation(() => {
    throw Object.assign(Error("SYNTHETIC denied"), { code: "EACCES" });
  });
  expect(() => f.store.assertAvailable()).toThrow(/stay paused/);
});
it("the real program saves and scans nothing while that file is present", async () => {
  const h = nativeCaptureHarness(),
    text = buildSettingsJson(config);
  try {
    await h.call("ctqa:compareSettings", null, text);
    await h.call("ctqa:assertSetupAvailable");
    fs.writeFileSync(path.join(h.profile, "ctqa-setup-journal.json"), "{");
    const before = tree(h.profile);
    for (const [channel, args] of [
      ["ctqa:assertSetupAvailable", []],
      ["ctqa:pickSetupFolder", []],
      ["ctqa:compareSettings", [text, buildSettingsJson({ ...config, dueDay: 12 })]],
      ["ctqa:saveCopy", ["synthetic.pdf", new Uint8Array([1, 2])]],
      ["ctqa:saveFailedImport", ["synthetic.pdf", "pdf-read-failed", new Uint8Array([1])]],
      ["ctqa:startFolderScan", [{}]],
    ] as const)
      await expect(h.call(channel, ...args)).rejects.toThrow(/stay paused/);
    await h.call("ctqa:endFolderScan", "absent");
    expect(tree(h.profile)).toEqual(before);
  } finally {
    h.cleanup();
  }
});
it.each(["leftover", "linked"] as const)(
  "startup stays paused and keeps settings and filings with a %s folder setup record",
  async (kind) => {
    const f = fixture(),
      native = buildSettingsJson(config),
      filings = '{"r42":"Monthly","__proto__":"Other"}',
      pre = { settings: JSON.stringify(config), filings: '{"r42":"Other"}', native },
      journal = JSON.stringify(
        kind === "leftover"
          ? { version: 2, pre, written: native }
          : {
              version: 3,
              setupId: crypto.randomUUID(),
              pre,
              written: native,
              localTarget: pre.settings,
            },
      );
    if (kind === "leftover") fs.writeFileSync(f.journal, "{");
    localStorage.setItem(SETTINGS_KEY, pre.settings);
    localStorage.setItem("qa-filings", filings);
    localStorage.setItem(SETTINGS_JOURNAL, journal);
    const write = vi.fn(),
      assertSetupAvailable = async () => f.store.assertAvailable(),
      io: SettingsIO = {
        get: (key) => localStorage.getItem(key),
        set: (key, value) => localStorage.setItem(key, value),
        remove: (key) => localStorage.removeItem(key),
        readNative: async () => native,
        writeNative: write,
        assertSetupAvailable,
      };
    const unchanged = () => {
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(pre.settings);
      expect(localStorage.getItem("qa-filings")).toBe(filings);
      expect(localStorage.getItem(SETTINGS_JOURNAL)).toBe(journal);
      expect(write).not.toHaveBeenCalled();
    };
    await expect(recoverSettings(io)).rejects.toThrow(/paused/);
    unchanged();
    Object.assign(window, {
      ctqaDesktop: {
        assertSetupAvailable,
        readSettings: async () => native,
        compareSettings: write,
        listCatalog: async () => [],
        listFailedImports: async () => [],
      },
    });
    const hook = renderHook(() => useQa(), { wrapper });
    await waitFor(() => expect(hook.result.current.startupError).toMatch(/paused/));
    expect(hook.result.current.catalogReadyForScan).toBe(false);
    unchanged();
  },
);
it("refuses malformed settings, and settings that changed while a save was being checked", async () => {
  const f = fixture(),
    file = path.join(f.root, "Settings.json"),
    text = buildSettingsJson(config);
  let gate = Promise.resolve();
  const store = createSettingsStore(
    () => file,
    async (value: string) => {
      schema.fromSettingsJson(value);
      await gate;
    },
  );
  await store.write(text, null);
  const before = tree(f.root);
  await expect(store.write('{"SchemaVersion":999}', text)).rejects.toThrow();
  expect(tree(f.root)).toEqual(before);
  let release = () => {};
  gate = new Promise<void>((done) => {
    release = done;
  });
  const waiting = store.write(buildSettingsJson({ ...config, dueDay: 11 }), text),
    newer = buildSettingsJson({ ...config, dueDay: 12 });
  fs.writeFileSync(file, newer);
  release();
  await expect(waiting).rejects.toThrow(/changed/);
  expect(store.read()).toBe(newer);
});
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
  const dispose = vi.fn();
  new Function(
    "win",
    "folderScans",
    "localRefresh",
    "APP_URL",
    lifecycle + "\nfunction attach() {\n" + body + "\n}\nattach();",
  )(win, leases, { dispose }, "ctqa://app/");
  expect(leases.size).toBe(1);
  expect(listeners.has("destroyed")).toBe(true);
  listeners.get("destroyed")!();
  expect(leases.size).toBe(0);
  expect(dispose).toHaveBeenCalledWith(contents);
});
