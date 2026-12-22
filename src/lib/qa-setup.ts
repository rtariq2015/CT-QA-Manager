import { normalizeConfig, type Config, type FolderKind, type UnitConfig } from "./qa-settings";
import { newSource, newUnit } from "./qa-identity";
import type { ScannerId } from "./qa-data";
import { archiveRootFor, identifierAliases } from "../../electron/unit-schema.mjs";

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, ordered(item)]),
    );
  return value;
}
const valueToken = (value: unknown): string => JSON.stringify(ordered(value));
// Settings.json emits an empty credential target and omits empty usernames.
// Compare those existing wire defaults without changing stored draft metadata.
const configToken = (config: UnitConfig): string =>
  valueToken({
    ...config,
    sources: config.sources.map((source) => ({
      ...source,
      user: source.user === undefined ? "" : source.user,
      credentialTarget: source.credentialTarget === undefined ? "" : source.credentialTarget,
    })),
  });
export const settingsBaseToken = (config: Config): string => configToken(normalizeConfig(config));
export interface SetupDraft {
  baseToken: string;
  value: UnitConfig;
  dirty: boolean;
  conflict: boolean;
  folderModels?: Record<string, string>; // Draft only: unit ID to the source that supplied its model.
  pendingIdentifiers?: Record<string, { id: string; revision: number; confirmedAt: string }>;
}
export function createSetupDraft(config: Config): SetupDraft {
  const value = normalizeConfig(config);
  return { baseToken: settingsBaseToken(value), value, dirty: false, conflict: false };
}
export function editSetupDraft(
  draft: SetupDraft,
  changes: Partial<UnitConfig>,
  recheckSource?: string,
): SetupDraft {
  const value = { ...draft.value, ...changes };
  if (changes.sources) {
    value.sources = changes.sources.map((source) => {
      const before = draft.value.sources.find((s) => s.id === source.id);
      if (
        !source.portableFolderId ||
        (source.id !== recheckSource &&
          before?.path === source.path &&
          before.kind === source.kind &&
          before.unitId === source.unitId)
      )
        return source;
      const copy = { ...source };
      delete copy.portableFolderId;
      return copy;
    });
  }
  const folderModels = { ...draft.folderModels };
  for (const [unitId, sourceId] of Object.entries(folderModels)) {
    const before = draft.value.sources.find((s) => s.id === sourceId);
    const after = value.sources.find((s) => s.id === sourceId);
    if (
      sourceId !== recheckSource &&
      after &&
      after.unitId === unitId &&
      before?.path === after.path &&
      after.enabled !== false
    )
      continue;
    delete folderModels[unitId];
    value.units = value.units.map((u) => {
      if (u.id !== unitId) return u;
      const copy = { ...u };
      delete copy.model;
      return copy;
    });
    value.sources = value.sources.map((s) => {
      if (s.unitId !== unitId) return s;
      const copy = { ...s };
      delete copy.scanner;
      return copy;
    });
  }
  return {
    ...draft,
    ...(draft.folderModels && { folderModels }),
    value,
    dirty: configToken(value) !== draft.baseToken,
  };
}
export function refreshSetupDraft(draft: SetupDraft, config: Config): SetupDraft {
  const token = settingsBaseToken(config);
  if (token === draft.baseToken) return draft;
  return draft.dirty ? { ...draft, conflict: true } : createSetupDraft(config);
}
export function addSetupScanner(
  draft: SetupDraft,
  name: string,
  model: ScannerId,
  path: string,
  kind: FolderKind,
  serial = "",
  location = "",
): SetupDraft {
  if (!name.trim()) throw Error("Enter a scanner name");
  const unit = newUnit(name.trim(), model, "", { location: location.trim() }),
    source = newSource(unit, path.trim(), kind);
  const next = editSetupDraft(draft, {
    units: [...draft.value.units, unit],
    sources: [...draft.value.sources, source],
  });
  return serial.trim() ? editSetupIdentifier(next, unit.id, "serial", serial.trim()) : next;
}
/** A pending manual edit has one ID/time/revision; committed records are retained as tombstones. */
export function editSetupIdentifier(
  draft: SetupDraft,
  unitId: string,
  kind: "serial" | "systemId",
  value: string,
): SetupDraft {
  const unit = draft.value.units.find((u) => u.id === unitId);
  if (!unit?.model)
    throw new Error("Choose a supported scanner model before configuring an identifier");
  const key = JSON.stringify([unitId, kind]);
  const pending = draft.pendingIdentifiers?.[key] ?? {
    id: `mapping-${crypto.randomUUID()}`,
    revision:
      Math.max(
        0,
        ...draft.value.identifierMappings
          .filter((m) => m.unitId === unitId && m.kind === kind)
          .map((m) => m.revision),
      ) + 1,
    confirmedAt: new Date().toISOString(),
  };
  const identifierMappings = draft.value.identifierMappings
    .filter((m) => m.id !== pending.id)
    .map((m) =>
      m.unitId === unitId && m.kind === kind && m.status === "active"
        ? { ...m, status: "retired" as const }
        : m,
    );
  if (value)
    identifierMappings.push({
      id: pending.id,
      revision: pending.revision,
      unitId,
      model: unit.model,
      kind,
      value,
      status: "active",
      provenance: { kind: "operator-entered", confirmedAt: pending.confirmedAt },
    });
  const units = draft.value.units.map((u) => {
    const { serial: _serial, systemId: _systemId, ...metadata } = u;
    return { ...metadata, ...identifierAliases(u, identifierMappings) };
  });
  return {
    ...editSetupDraft(draft, { units, identifierMappings }),
    pendingIdentifiers: { ...draft.pendingIdentifiers, [key]: pending },
  };
}
export function linkSetupFolder(
  draft: SetupDraft,
  unitId: string,
  path: string,
  kind: FolderKind,
): SetupDraft {
  const unit = draft.value.units.find(
    (unit) => unit.id === unitId && !unit.retired && !unit.provisional,
  );
  if (!unit) throw Error("Choose a scanner");
  return editSetupDraft(draft, {
    sources: [...draft.value.sources, newSource(unit, path.trim(), kind)],
  });
}

/** Compare editable values without validating half-entered input. */
export const setupDraftToken = (value: UnitConfig): string => configToken(value);
export function editSetupUnit(
  draft: SetupDraft,
  unitId: string,
  changes: { name?: string; location?: string },
): SetupDraft {
  const oldUnits = (JSON.parse(draft.baseToken) as UnitConfig).units;
  const units = draft.value.units.map((unit) => {
    if (unit.id !== unitId) return unit;
    const next = { ...unit, ...changes };
    if (!oldUnits.some((old) => old.id === unitId)) {
      const archiveNaming = {
        version: 1 as const,
        nameAtCreation: next.name,
        locationAtCreation: next.location ?? "",
      };
      try {
        return { ...next, archiveNaming, archiveRoot: archiveRootFor(next.id, archiveNaming) };
      } catch {
        /* keep invalid pending text; validation before preview/save reports it */
      }
    }
    return next;
  });
  return editSetupDraft(draft, { units });
}
