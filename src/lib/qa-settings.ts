import { unitDisplayName } from "./qa-unit-name";
import {
  validateConfig,
  fromSettingsJson,
  toSettingsJson,
  inferLegacyModel,
} from "../../electron/unit-schema.mjs";
import { SCANNERS, type ScannerId } from "./qa-data";

export type FolderKind = "local" | "network";

/** Where the Settings page keeps its copy on this computer. */
export const SETTINGS_KEY = "qa-settings";
/** Machine connection fields stay in the current machine cache, never portable files. */
export function portableConfig(raw: Config): UnitConfig {
  const c = normalizeConfig(raw);
  return { ...c, sources: c.sources.map(({ user: _u, credentialTarget: _c, ...s }) => s) };
}

export interface ScannerUnit {
  color?: string;
  dailyHistory?: { before: string; mode: "every" | "weekdays" | "weekends" | "off" }[];
  dailyPlan?: { mode: "default" | "every" | "weekdays" | "weekends" | "off"; excluded: string[] };
  id: string;
  name: string;
  model?: ScannerId;
  archiveRoot: string;
  serial?: string;
  systemId?: string;
  provisional?: boolean;
  retired?: boolean;
  location?: string;
  archiveNaming?: { version: 1; nameAtCreation: string; locationAtCreation?: string };
}
export interface IdentifierMapping {
  id: string;
  revision: number;
  unitId: string;
  model?: ScannerId;
  kind: "serial" | "systemId";
  value: string;
  status: "active" | "retired";
  provenance:
    | { kind: "legacy-configured" }
    | { kind: "operator-entered"; confirmedAt: string }
    | {
        kind: "printed-confirmed";
        confirmedAt: string;
        contentDigest: string;
        page: number;
        ruleId: string;
      };
}
export interface IdentityDecision {
  unitId: string;
  model: ScannerId;
  basis: "operator";
}
export interface Source {
  enabled?: boolean;
  kindMode?: "auto" | "manual";
  id?: string;
  unitId?: string;
  bindingRevision?: number;
  portableFolderId?: string;
  credentialTarget?: string;
  name: string;
  path: string;
  scanner?: ScannerId;
  user?: string;
  /** Chosen by hand on the Settings page; falls back to what the path looks like. */
  kind?: FolderKind;
}

export interface Config {
  schemaVersion?: 2 | 3;
  units?: ScannerUnit[];
  assignments?: Record<string, IdentityDecision>;
  identifierMappings?: IdentifierMapping[];
  sources: Source[];
  dueDay: number;
  days: "every" | "weekdays";
  sync: "launch" | "1" | "5" | "10" | "15" | "30" | "60";
}

export interface UnitConfig extends Config {
  schemaVersion: 3;
  units: ScannerUnit[];
  assignments: Record<string, IdentityDecision>;
  identifierMappings: IdentifierMapping[];
}
export const DEFAULT: Config = {
  sources: [
    { name: "CT Flash", path: "\\\\server\\CTQA\\CT Flash", kind: "network", scanner: "flash" },
    { name: "CT Edge", path: "\\\\server\\CTQA\\CT Edge", kind: "network", scanner: "edge" },
    {
      name: "MDP Building (Drive)",
      path: "\\\\server\\CTQA\\MDP Building",
      kind: "network",
      scanner: "drive",
    },
    { name: "CT Xcite", path: "E:\\EXCITE-ED", kind: "local", scanner: "xcite" },
  ],
  dueDay: 10,
  days: "every",
  sync: "5",
};

const KINDS: readonly string[] = ["local", "network"];
const DAYS: readonly string[] = ["every", "weekdays"];
const SYNC: readonly string[] = ["launch", "1", "5", "10", "15", "30", "60"];

export const isLocalPath = (p: string) => /^[a-zA-Z]:[\\/]/.test(p.trim());
export const hasFolderPath = (source: Source) =>
  Boolean(source.path.trim() && source.path.trim() !== "\\\\");

/** The hand-picked type wins; only when none was picked does the path decide. */
export function kindOf(s: Source): FolderKind {
  if (s.kind === "local" || s.kind === "network") return s.kind;
  return isLocalPath(s.path) ? "local" : "network";
}

/** A folder the person actually opened in this browser window. */
export interface OpenedFolder {
  sourceId?: string;
  bindingRevision?: number;
  fullPath?: string;
  name: string;
  kind: FolderKind;
  count: number;
  at: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const folderName = (source: Source) =>
  source.path
    .trim()
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() ?? "";

export interface ConfiguredScanner {
  scanner: ScannerId | undefined;
  unitId?: string;
  name: string;
  folders: Source[];
  provisional?: boolean;
  retired?: boolean;
  archiveRoot?: string;
}

/** The physical registry includes scanners before their first folder/report. */
export function configuredScanners(
  sources: Source[],
  units: ScannerUnit[] = [],
): ConfiguredScanner[] {
  const groups: ConfiguredScanner[] = units.map((unit) => ({
    scanner: unit.model,
    unitId: unit.id,
    name: unitDisplayName(unit, units),
    folders: sources.filter((source) => source.unitId === unit.id && hasFolderPath(source)),
    ...(unit.provisional ? { provisional: true } : {}),
    ...(unit.retired ? { retired: true } : {}),
    archiveRoot: unit.archiveRoot,
  }));
  const known = new Set(units.map((unit) => unit.id));
  const fallback = new Map<string, ConfiguredScanner>();
  for (const source of sources) {
    if (!hasFolderPath(source) || (source.unitId && known.has(source.unitId))) continue;
    const key = source.unitId ?? source.id ?? JSON.stringify([source.name, source.path]);
    const previous = fallback.get(key);
    if (previous) previous.folders.push(source);
    else
      fallback.set(key, {
        scanner: source.scanner,
        ...(source.unitId ? { unitId: source.unitId } : {}),
        name: source.name,
        folders: [source],
      });
  }
  return [...groups, ...fallback.values()];
}

/** Active views exclude retired units; historical filters keep the full registry. */
export function activeConfiguredScanners(
  sources: Source[],
  units: ScannerUnit[] = [],
): ConfiguredScanner[] {
  return configuredScanners(sources, units).filter((scanner) => !scanner.retired);
}

/** True when an opened folder is the one this scanner is configured to use. */
export function folderMatches(s: Source, o: OpenedFolder): boolean {
  return Boolean(s.id && o.sourceId === s.id && o.bindingRevision === s.bindingRevision);
}

export interface FolderRow {
  source: Source;
  opened: OpenedFolder | undefined;
}

/** One row per configured folder, marked with the folder opened for it (if any). */
export function folderRows(sources: Source[], opened: OpenedFolder[]): FolderRow[] {
  return sources.map((source) => ({
    source,
    opened: opened.find((o) => folderMatches(source, o)),
  }));
}

/** Folders opened that no configured scanner points at. */
export function unmatchedFolders(sources: Source[], opened: OpenedFolder[]): OpenedFolder[] {
  return opened.filter((o) => !sources.some((s) => folderMatches(s, o)));
}

/** Settings.json for the Windows program: local folders never carry a login. */
export function buildSettingsJson(cfg: Config): string {
  return toSettingsJson(
    typeof window !== "undefined" && window.ctqaPortableEnabled
      ? portableConfig(cfg)
      : normalizeConfig(cfg),
  );
}

/** Validate first; invalid persisted settings are never silently discarded. */
export function normalizeConfig(raw: unknown): UnitConfig {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Config).sources))
    throw new Error("Settings must contain a scanner folder list");
  const c = raw as Config;
  if (c.schemaVersion !== undefined) return validateConfig(c) as UnitConfig;
  const sources = c.sources.map((source) => {
    if (
      !source ||
      typeof source !== "object" ||
      typeof source.name !== "string" ||
      !source.name.trim() ||
      typeof source.path !== "string"
    )
      throw new Error("Invalid scanner folder");
    const scanner = source.scanner ?? inferLegacyModel(source);
    return { ...source, ...(scanner ? { scanner } : {}) };
  });
  return validateConfig({ ...c, sources }) as UnitConfig;
}

export function parseBackupSettings(raw: unknown): UnitConfig {
  return normalizeConfig(raw);
}

/** Read settings using the same contract as the native boundary. */
export function parseSettingsJson(text: string): UnitConfig {
  const raw = JSON.parse(text.trim()) as { SchemaVersion?: number };
  if (raw.SchemaVersion !== undefined) return fromSettingsJson(text) as UnitConfig;
  // Legacy model inference is metadata migration only, never report assignment.
  const migrated = fromSettingsJson(text) as UnitConfig;
  return migrated;
}
