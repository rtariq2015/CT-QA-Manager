import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { vi } from "vitest";
import * as schema from "../../electron/unit-schema.mjs";
import {
  buildSettingsJson,
  normalizeConfig,
  parseSettingsJson,
  type Config,
} from "@/lib/qa-settings";
import type { DesktopBridge } from "@/lib/qa-desktop";
const require = createRequire(import.meta.url);
const { createSettingsStore } = require("../../electron/settings-store.cjs");
const { createFolderPicker } = require("../../electron/folder-picker.cjs");
/** Real settings store and folder picker on fresh made-up paths; only the dialog and IPC are injected. */
export async function setupDesktop(
  config: (folders: { original: string; second: string; extra: string }) => Config,
) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "ctqaE1-")),
    app = path.join(root, "app"),
    profile = path.join(root, "profile");
  const folders = {
    original: path.join(root, "original"),
    second: path.join(root, "second"),
    extra: path.join(root, "extra"),
  };
  for (const folder of [app, profile, ...Object.values(folders)]) fs.mkdirSync(folder);
  for (const folder of Object.values(folders))
    fs.writeFileSync(path.join(folder, "sentinel.txt"), "synthetic source bytes remain unchanged");
  const initial = parseSettingsJson(buildSettingsJson(normalizeConfig(config(folders)))),
    library = path.join(app, "QA Library"),
    journal = path.join(profile, "setup.json");
  const native = createSettingsStore(
    () => path.join(profile, "Settings.json"),
    async (text: string) => schema.fromSettingsJson(text),
  );
  await native.write(buildSettingsJson(initial), null);
  const queue: (string | null | Error)[] = [];
  const unsupported = async (): Promise<never> => {
    throw Error("This synthetic fixture does not run imports, credentials or exports");
  };
  const bridge: DesktopBridge = {
    readSettings: async () => native.read(),
    compareSettings: vi.fn(async (expected, next) => native.write(next, expected)),
    saveSettings: unsupported,
    listCatalog: async () => [],
    listFailedImports: async () => [],
    settledFailedImports: async () => [],
    saveFailedImport: unsupported,
    openFailedImport: unsupported,
    reviewFailedImport: unsupported,
    forgetLogin: vi.fn(async () => {}),
    saveLogin: vi.fn(async () => {}),
    approveLegacyLogin: vi.fn(async () => false),
    loginStatus: async () => "none",
    saveCopy: unsupported,
    openLibrary: unsupported,
    backupDestination: async () => null,
    chooseBackupDestination: unsupported,
    disconnectBackupDestination: unsupported,
    writeOffsiteBackup: unsupported,
    testFolder: vi.fn(async () => ({ ok: true })),
    startFolderScan: unsupported,
    nextFolderBatch: unsupported,
    endFolderScan: async () => {},
  };
  const store = createFolderPicker({
    journalPath: () => journal,
    picker: async () => {
      const value = queue.shift();
      if (value instanceof Error) throw value;
      return value ?? null;
    },
  });
  Object.assign(bridge, {
    assertSetupAvailable: async () => store.assertAvailable(),
    pickSetupFolder: vi.fn(() => store.pick({ check: () => {} })),
  });
  return {
    root,
    folders,
    app,
    library,
    journal,
    initial,
    native,
    bridge,
    queue,
    dispose: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
