import {
  validateAssignmentEvidence,
  validatePrintedIdentity,
} from "../../electron/unit-schema.mjs";
import { newestFirst, type Report } from "./qa-data";
import { linkPortableFolders } from "./qa-portable-folders";
import { desktop } from "./qa-desktop";
import { FILING_HISTORY_KEY, parseFilingHistory, type Filing } from "./qa-filings";
import {
  DEFAULT,
  buildSettingsJson,
  normalizeConfig,
  parseSettingsJson,
  portableConfig,
  SETTINGS_KEY,
  type UnitConfig,
} from "./qa-settings";
import {
  browserSettingsLock,
  parseFilings,
  persistSettings,
  recoverSettings,
  type SettingsIO,
} from "./qa-settings-transaction";
import type { Filings } from "./qa-store-types";
import { qaCommit, type QaWriteAdmission } from "./qa-write-barrier";

/** Where settings are kept: this window's storage and, in the desktop program, Settings.json. */
export const persistenceIO = (admission?: QaWriteAdmission): SettingsIO => {
  const bridge = desktop();
  return {
    portable: window.ctqaPortableEnabled === true,
    portableRecoveryCommitted: window.ctqaPortableRecoveryCommitted === true,
    get: (k) => localStorage.getItem(k),
    set: (k, v) => {
      if (admission) qaCommit(admission, () => localStorage.setItem(k, v));
      else localStorage.setItem(k, v);
    },
    remove: (k) => {
      if (admission) qaCommit(admission, () => localStorage.removeItem(k));
      else localStorage.removeItem(k);
    },
    lock: browserSettingsLock,
    ...(bridge
      ? {
          ...(bridge.assertSetupAvailable
            ? { assertSetupAvailable: bridge.assertSetupAvailable.bind(bridge) }
            : {}),
          readNative: () => bridge.readSettings(),
          writeNative: async (next: string | null, expected: string | null) => {
            if (!bridge.compareSettings)
              throw new Error(
                "Native settings transaction support is unavailable; scans remain paused",
              );
            await bridge.compareSettings(expected, next);
          },
        }
      : {}),
  };
};

/** Finishes any interrupted save, then reads the settings, filing decisions and saved reports. */
export async function loadSavedState(admission: QaWriteAdmission): Promise<{
  config: UnitConfig;
  filings: Filings;
  history: Filing[];
  reports: Report[];
}> {
  const io = persistenceIO(admission);
  if (window.ctqaPortableExpected && !window.ctqaPortableEnabled)
    throw new Error("Saved portable QA state could not be opened; original data is retained.");
  await recoverSettings(io, admission);
  const native = await io.readNative?.();
  const local = io.get(SETTINGS_KEY);
  if (
    window.ctqaPortableEnabled &&
    local !== null &&
    (native === null ||
      native === undefined ||
      buildSettingsJson(portableConfig(parseSettingsJson(native))) !==
        buildSettingsJson(portableConfig(JSON.parse(local))))
  )
    throw new Error(
      "Saved portable and native settings disagree; both were retained. Resolve recovery before scanning.",
    );
  let current = native
    ? parseSettingsJson(native)
    : local
      ? normalizeConfig(JSON.parse(local))
      : normalizeConfig({
          sources: [],
          dueDay: 10,
          days: "every",
          sync: DEFAULT.sync,
        });
  if (window.ctqaPortableEnabled && local) {
    const cached = normalizeConfig(JSON.parse(local));
    current = {
      ...current,
      sources: current.sources.map((s) => {
        const prior = cached.sources.find(
          (p) =>
            p.id === s.id &&
            p.bindingRevision === s.bindingRevision &&
            p.path === s.path &&
            p.kind === s.kind,
        );
        return prior
          ? {
              ...s,
              ...(prior.user ? { user: prior.user } : {}),
              ...(prior.credentialTarget ? { credentialTarget: prior.credentialTarget } : {}),
            }
          : s;
      }),
    };
  }
  const filings = parseFilings(io.get("qa-filings"));
  const savedHistory = parseFilingHistory(io.get(FILING_HISTORY_KEY));
  // The library lists files by their stored names, not by date.
  const savedReports = [...((await desktop()?.listCatalog()) ?? [])].sort(newestFirst);
  for (const r of savedReports) {
    validatePrintedIdentity(r.identity, r.scanner, r.pages);
    const a = current.assignments[r.id];
    if (a)
      validateAssignmentEvidence(
        r,
        current.units.find((u) => u.id === a.unitId)!,
        current.units,
        current.identifierMappings,
      );
  }
  current = await linkPortableFolders(current, true);
  // Persist IDs once, before settings edits, catalog refresh or source scans.
  await persistSettings(io, current, undefined, { local, native: native ?? null }, admission);
  return { config: current, filings, history: savedHistory, reports: savedReports };
}
