import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import type { Source, UnitConfig } from "@/lib/qa-settings";
import { buildSettingsJson } from "@/lib/qa-settings";
import type { FolderBatch, FolderStart } from "@/lib/qa-desktop";
import * as schemaModule from "../../electron/unit-schema.mjs";

const require = createRequire(import.meta.url);
const fs: typeof import("node:fs") = require("node:fs");
const { createFolderScan } = require("../../electron/folder-scan.cjs");
const { createRealFolder } = require("../../electron/real-folder.cjs");
type Event = { sender: object; senderFrame: object };

/** Real native mapper + scan handlers; only app/connection boundaries are synthetic. */
export function nativeFolderHarness(
  config: UnitConfig,
  catalog: object = {
    scopedSourceStatus: () => ({ state: "unseen" }),
    linkSavedSource: () => ({ state: "unseen" }),
    unplacedReport: () => undefined,
  },
) {
  const handlers = new Map<string, unknown>();
  const main = readFileSync("electron/main.cjs", "utf8");
  const code = main
    .slice(
      main.indexOf("function folderFailure("),
      main.indexOf("// Backup copies of every PDF read"),
    )
    .replace('await import("./unit-schema.mjs")', "schemaModule");
  const noNetwork = () => {
    throw new Error("Network/account execution is forbidden in this synthetic harness");
  };
  const dependencies = {
    fs,
    schemaModule,
    process: { platform: process.platform },
    createHash,
    randomUUID,
    createFolderScan,
    localRefresh: { observe() {}, dispose() {} },
    libraryRoot: () => "/synthetic/archive",
    realFolder: createRealFolder(),
    settingsStore: { read: () => buildSettingsJson(config) },
    catalog,
    networkLogins: noNetwork,
    netUse: noNetwork,
    handleAppMessage: (name: string, handler: unknown) => handlers.set(name, handler),
  };
  const functions = new Function(
    ...Object.keys(dependencies),
    code + ";return {openSourceFolder};",
  )(...Object.values(dependencies)) as {
    openSourceFolder: (
      source: Source,
      open: (folder: string) => Promise<object>,
    ) => Promise<FolderStart>;
  };
  const event: Event = { sender: {}, senderFrame: {} };
  return {
    open: functions.openSourceFolder,
    start: (source: Source) =>
      (
        handlers.get("ctqa:startFolderScan") as (
          event: Event,
          source: Source,
        ) => Promise<FolderStart>
      )(event, source),
    next: (id: string) =>
      (handlers.get("ctqa:nextFolderBatch") as (event: Event, id: string) => Promise<FolderBatch>)(
        event,
        id,
      ),
    end: (id: string) =>
      (handlers.get("ctqa:endFolderScan") as (event: Event, id: string) => void)(event, id),
  };
}
