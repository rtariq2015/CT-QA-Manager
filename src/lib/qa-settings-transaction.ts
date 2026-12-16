import {
  buildSettingsJson,
  normalizeConfig,
  portableConfig,
  parseSettingsJson,
  SETTINGS_KEY,
  type UnitConfig,
  type Config,
} from "./qa-settings";
import type { ReportType } from "./qa-data";
import { FILING_HISTORY_KEY, parseFilingHistory, filingHistoryText } from "./qa-filings";
import type { SetupBridge, SetupSnapshot } from "./qa-desktop";
import { sha256 } from "../../electron/unit-schema.mjs";
export interface SettingsSetupPlan {
  token: string;
  digest: string;
}
import { settingsBaseToken } from "./qa-setup";

export class SettingsConflictError extends Error {
  constructor() {
    super("Settings changed elsewhere; reload or cancel pending changes before saving.");
  }
}
export interface SettingsExpected {
  base?: string;
  local?: string | null;
  native?: string | null;
}
import {
  assertQaWriteAdmission,
  withQaWriteAdmission,
  type QaWriteAdmission,
} from "./qa-write-barrier";
export function browserSettingsLock<T>(action: () => Promise<T>): Promise<T> {
  return withQaWriteAdmission(() => action());
}
function serialize<T>(
  io: SettingsIO,
  action: () => Promise<T>,
  admission?: QaWriteAdmission,
): Promise<T> {
  if (admission !== undefined) {
    assertQaWriteAdmission(admission);
    return action();
  }
  // Explicit isolated IO adapters may supply their own lock. Missing Web Locks
  // never selects that adapter: production/default authority always refuses.
  return io.lock ? io.lock(action) : browserSettingsLock(action);
}

export class SettingsTransactionError extends Error {
  constructor(
    message: string,
    readonly recovered: boolean,
  ) {
    super(message);
  }
}

export const SETTINGS_JOURNAL = "qa-settings-preimage-v2";
export interface SettingsIO {
  portable?: boolean;
  portableRecoveryCommitted?: boolean;
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  setup?: Pick<
    SetupBridge,
    "assertSetupAvailable" | "beginSetup" | "commitSetup" | "recoverSetup" | "finishSetup"
  >;
  readNative?(): Promise<string | null>;
  writeNative?(text: string | null, expected: string | null): Promise<void>;
  /** Production adapter supplies same-origin Web Locks; test IO may be isolated. */
  lock?<T>(action: () => Promise<T>): Promise<T>;
}
export function parseFilings(text: string | null): Record<string, ReportType> {
  const value: unknown = JSON.parse(text ?? "{}");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid filing map; nothing restored");
  const out: Record<string, ReportType> = {};
  for (const [id, type] of Object.entries(value)) {
    if (typeof type !== "string" || !["Daily", "Monthly", "Other"].includes(type))
      throw new Error("Invalid filing decision; nothing restored");
    Object.defineProperty(out, id, {
      value: type,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}
interface Preimage {
  settings: string | null;
  filings: string | null;
  native: string | null;
  history?: string | null;
}
function restoreLocal(io: SettingsIO, key: string, text: string | null) {
  if (text === null) io.remove(key);
  else io.set(key, text);
}
async function rollback(io: SettingsIO, pre: Preimage, written?: string) {
  // Browser journal and exact native preimage persist until every recovery write succeeds.
  await io.setup?.assertSetupAvailable();
  if (io.writeNative) {
    const current = (await io.readNative?.()) ?? null;
    if (current !== pre.native && current !== written)
      throw new Error("Native settings changed during recovery; preimage retained");
    if (current !== pre.native) await io.writeNative(pre.native, current);
  }
  await io.setup?.assertSetupAvailable();
  restoreLocal(io, SETTINGS_KEY, pre.settings);
  restoreLocal(io, "qa-filings", pre.filings);
  if (Object.hasOwn(pre, "history")) restoreLocal(io, FILING_HISTORY_KEY, pre.history ?? null);
}
function localSnapshot(io: SettingsIO): SetupSnapshot {
  return { settings: io.get(SETTINGS_KEY), filings: io.get("qa-filings") };
}
function checkSetupLocal(value: SetupSnapshot) {
  for (const text of [value.settings, value.filings])
    if (text !== null && (typeof text !== "string" || text.length > 2 * 1024 * 1024))
      throw new Error("Unbounded setup recovery snapshot; scans paused");
  if (value.settings !== null) normalizeConfig(JSON.parse(value.settings));
  parseFilings(value.filings);
}
function installSetupLocal(io: SettingsIO, value: SetupSnapshot) {
  checkSetupLocal(value);
  if (io.get(SETTINGS_KEY) !== value.settings) restoreLocal(io, SETTINGS_KEY, value.settings);
  if (io.get("qa-filings") !== value.filings) restoreLocal(io, "qa-filings", value.filings);
  if (io.get(SETTINGS_KEY) !== value.settings || io.get("qa-filings") !== value.filings)
    throw new Error("Setup local recovery readback failed; scans paused");
}
async function recoverUnlocked(io: SettingsIO): Promise<void> {
  const text = io.get(SETTINGS_JOURNAL);
  if (text && text.length > 8 * 1024 * 1024)
    throw new Error("Settings journal is too large; scans paused");
  const linked = text ? JSON.parse(text) : null;
  if (linked?.version === 4 && linked.kind === "filings") {
    if (
      !linked.pre ||
      !linked.target ||
      Object.keys(linked).sort().join() !== "kind,pre,target,version"
    )
      throw new Error("Invalid filing recovery journal; scans paused");
    for (const value of [linked.pre, linked.target]) {
      if (
        Object.keys(value).sort().join() !== "filings,history" ||
        ![value.filings, value.history].every((v) => v === null || typeof v === "string")
      )
        throw new Error("Invalid filing recovery preimage; scans paused");
      parseFilings(value.filings);
      parseFilingHistory(value.history);
    }
    await io.setup?.assertSetupAvailable();
    if (io.portable && io.portableRecoveryCommitted) {
      if (
        io.get("qa-filings") !== linked.target.filings ||
        io.get(FILING_HISTORY_KEY) !== linked.target.history
      )
        throw new SettingsConflictError();
      io.remove(SETTINGS_JOURNAL);
      if (io.get(SETTINGS_JOURNAL) !== null) throw new Error("Filing recovery cleanup failed");
      return;
    }
    for (const [key, field] of [
      ["qa-filings", "filings"],
      [FILING_HISTORY_KEY, "history"],
    ] as const) {
      const current = io.get(key);
      if (current !== linked.pre[field] && current !== linked.target[field])
        throw new SettingsConflictError();
      if (current !== linked.pre[field]) restoreLocal(io, key, linked.pre[field]);
      if (io.get(key) !== linked.pre[field]) throw new Error("Filing recovery readback failed");
    }
    if (io.get(SETTINGS_JOURNAL) !== text) throw new SettingsConflictError();
    io.remove(SETTINGS_JOURNAL);
    if (io.get(SETTINGS_JOURNAL) !== null) throw new Error("Filing recovery cleanup failed");
    return;
  }
  if (linked?.version === 3) {
    if (
      typeof linked.setupId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(linked.setupId) ||
      !linked.pre ||
      typeof linked.written !== "string" ||
      typeof linked.localTarget !== "string"
    )
      throw new Error("Invalid linked setup journal; scans paused");
    checkSetupLocal(linked.pre);
    normalizeConfig(JSON.parse(linked.localTarget));
    if (linked.pre.native !== null) parseSettingsJson(linked.pre.native);
    parseSettingsJson(linked.written);
  }
  // Do not apply an unrelated legacy transaction over a pending native setup.
  if ((!linked || linked.version === 3) && io.setup) {
    const observed = localSnapshot(io);
    const recovery = await io.setup.recoverSetup(observed, linked?.setupId);
    if (recovery) {
      if (
        io.get(SETTINGS_JOURNAL) !== text ||
        JSON.stringify(localSnapshot(io)) !== JSON.stringify(observed)
      )
        throw new SettingsConflictError();
      checkSetupLocal(recovery.local);
      if (
        io.portable &&
        io.portableRecoveryCommitted &&
        (recovery.local.settings !== linked?.localTarget ||
          recovery.local.filings !== linked?.pre.filings ||
          recovery.native !== linked?.written)
      )
        throw new SettingsConflictError();
      if ((await io.readNative?.()) !== recovery.native) throw new SettingsConflictError();
      if (JSON.stringify(localSnapshot(io)) !== JSON.stringify(observed))
        throw new SettingsConflictError();
      installSetupLocal(io, recovery.local);
      io.remove(SETTINGS_JOURNAL);
      if (io.get(SETTINGS_JOURNAL) !== null)
        throw new Error("Setup journal cleanup failed; scans paused");
      await io.setup.finishSetup(recovery.id, localSnapshot(io), true);
      return;
    }
  }
  if (linked?.version === 3) {
    if (io.portable && io.portableRecoveryCommitted) {
      if (
        (await io.readNative?.()) !== linked.written ||
        io.get(SETTINGS_KEY) !== linked.localTarget ||
        io.get("qa-filings") !== linked.pre.filings
      )
        throw new SettingsConflictError();
      io.remove(SETTINGS_JOURNAL);
      if (io.get(SETTINGS_JOURNAL) !== null) throw new Error("Setup journal cleanup failed");
      return;
    }
    if (!io.setup || (await io.readNative?.()) !== linked.pre.native)
      throw new Error("Linked native setup intent missing or unavailable; recovery paused");
    const current = localSnapshot(io);
    if (
      ![linked.pre.settings, linked.localTarget].includes(current.settings) ||
      current.filings !== linked.pre.filings
    )
      throw new SettingsConflictError();
    installSetupLocal(io, linked.pre);
    io.remove(SETTINGS_JOURNAL);
    if (io.get(SETTINGS_JOURNAL) !== null)
      throw new Error("Setup journal cleanup failed; scans paused");
    return;
  }
  if (linked?.version === 2) {
    await io.setup?.assertSetupAvailable();
    if (io.portable && io.portableRecoveryCommitted) {
      if (
        !linked.pre ||
        !["settings", "filings", "native"].every(
          (k) => linked.pre[k] === null || typeof linked.pre[k] === "string",
        ) ||
        typeof linked.written !== "string"
      )
        throw new Error("Invalid committed settings journal; scans paused");
      parseFilings(linked.pre.filings);
      if (Object.hasOwn(linked.pre, "history")) parseFilingHistory(linked.pre.history);
      if (
        (await io.readNative?.()) !== linked.written ||
        io.get(SETTINGS_KEY) === null ||
        buildSettingsJson(portableConfig(JSON.parse(io.get(SETTINGS_KEY)!))) !==
          buildSettingsJson(portableConfig(parseSettingsJson(linked.written)))
      )
        throw new SettingsConflictError();
      io.remove(SETTINGS_JOURNAL);
      if (io.get(SETTINGS_JOURNAL) !== null) throw new Error("Settings journal cleanup failed");
      return;
    }
  }
  await recoverLegacyUnlocked(io);
}
async function recoverLegacyUnlocked(io: SettingsIO): Promise<void> {
  const journal = io.get(SETTINGS_JOURNAL);
  if (!journal) return;
  const value = JSON.parse(journal) as { version?: number; pre?: Preimage; written?: string };
  if (
    value.version !== 2 ||
    !value.pre ||
    !["settings", "filings", "native"].every(
      (k) =>
        value.pre![k as keyof Preimage] === null ||
        typeof value.pre![k as keyof Preimage] === "string",
    )
  )
    throw new Error("Settings recovery preimage is unreadable; scans remain paused");
  if (value.pre.settings !== null) normalizeConfig(JSON.parse(value.pre.settings));
  parseFilings(value.pre.filings);
  if (Object.hasOwn(value.pre, "history")) parseFilingHistory(value.pre.history ?? null);
  if (value.pre.native !== null) parseSettingsJson(value.pre.native);
  if (value.written !== undefined && typeof value.written !== "string")
    throw new Error("Invalid settings recovery journal");
  await rollback(io, value.pre, value.written);
  io.remove(SETTINGS_JOURNAL);
}
async function persistUnlocked(
  io: SettingsIO,
  input: Config,
  filings?: Record<string, ReportType>,
  expected?: SettingsExpected,
  setupPlan?: SettingsSetupPlan,
  admission?: QaWriteAdmission,
): Promise<UnitConfig> {
  const next = normalizeConfig(input);
  const checked = filings === undefined ? undefined : parseFilings(JSON.stringify(filings));
  if (io.get(SETTINGS_JOURNAL))
    throw new Error("Settings recovery must finish before another write");
  const pre: Preimage = {
    settings: io.get(SETTINGS_KEY),
    filings: io.get("qa-filings"),
    native: (await io.readNative?.()) ?? null,
    history: io.get(FILING_HISTORY_KEY),
  };
  if (
    io.get(SETTINGS_KEY) !== pre.settings ||
    io.get("qa-filings") !== pre.filings ||
    io.get(FILING_HISTORY_KEY) !== pre.history
  )
    throw new SettingsConflictError();
  if (expected) {
    if (Object.hasOwn(expected, "local") && expected.local !== pre.settings)
      throw new SettingsConflictError();
    if (Object.hasOwn(expected, "native") && expected.native !== pre.native)
      throw new SettingsConflictError();
    if (
      expected.base &&
      (pre.settings === null ||
        settingsBaseToken(JSON.parse(pre.settings)) !== expected.base ||
        (io.readNative &&
          (pre.native === null ||
            (io.portable
              ? settingsBaseToken(portableConfig(parseSettingsJson(pre.native))) !==
                settingsBaseToken(portableConfig(JSON.parse(pre.settings)))
              : settingsBaseToken(parseSettingsJson(pre.native)) !== expected.base))))
    )
      throw new SettingsConflictError();
  }
  if (pre.settings !== null) normalizeConfig(JSON.parse(pre.settings));
  parseFilings(pre.filings);
  parseFilingHistory(pre.history ?? null);
  if (pre.native !== null) parseSettingsJson(pre.native);
  const written = buildSettingsJson(io.portable ? portableConfig(next) : next);
  if (
    pre.settings === JSON.stringify(next) &&
    (!io.writeNative || pre.native === written) &&
    checked === undefined &&
    !setupPlan
  )
    return next;
  if (setupPlan) {
    if (!io.setup || !io.writeNative || !io.readNative || checked !== undefined)
      throw new Error(
        "Native folder setup is unavailable or cannot change filings in the same operation",
      );
    if (
      !/^[a-f0-9-]{36}$/.test(setupPlan.token) ||
      !/^[a-f0-9]{64}$/.test(setupPlan.digest) ||
      sha256(written) !== setupPlan.digest
    )
      throw new SettingsConflictError();
    const localTarget = JSON.stringify(next);
    const journal = JSON.stringify({
      version: 3,
      setupId: setupPlan.token,
      pre,
      written,
      localTarget,
    });
    io.set(SETTINGS_JOURNAL, journal);
    if (io.get(SETTINGS_JOURNAL) !== journal)
      throw new SettingsTransactionError(
        "Setup journal could not be verified; recovery required",
        false,
      );
    try {
      const begun = await io.setup.beginSetup(
        setupPlan.token,
        pre.native,
        { settings: pre.settings, filings: pre.filings },
        setupPlan.digest,
        localTarget,
      );
      if (
        begun.id !== setupPlan.token ||
        (await io.readNative()) !== written ||
        io.get(SETTINGS_KEY) !== pre.settings ||
        io.get("qa-filings") !== pre.filings
      )
        throw new SettingsConflictError();
      installSetupLocal(io, { settings: localTarget, filings: pre.filings });
      await io.setup.commitSetup(begun.id, localSnapshot(io));
      if (
        io.get(SETTINGS_JOURNAL) !== journal ||
        io.get(SETTINGS_KEY) !== localTarget ||
        io.get("qa-filings") !== pre.filings ||
        (await io.readNative()) !== written
      )
        throw new SettingsConflictError();
      io.remove(SETTINGS_JOURNAL);
      if (io.get(SETTINGS_JOURNAL) !== null) throw new Error("Setup journal cleanup failed");
      await io.setup.finishSetup(begun.id, localSnapshot(io), true);
      return next;
    } catch {
      throw new SettingsTransactionError(
        "Folder setup was interrupted; retained recovery records must finish before further writes or scans",
        false,
      );
    }
  }
  io.set(SETTINGS_JOURNAL, JSON.stringify({ version: 2, pre, written }));
  try {
    if (io.writeNative && written !== pre.native) await io.writeNative(written, pre.native);
    io.set(SETTINGS_KEY, JSON.stringify(next));
    if (checked !== undefined) io.set("qa-filings", JSON.stringify(checked));
    if (checked !== undefined) io.set(FILING_HISTORY_KEY, filingHistoryText([]));
    io.remove(SETTINGS_JOURNAL);
    return next;
  } catch (error) {
    try {
      await rollback(io, pre, written);
      io.remove(SETTINGS_JOURNAL);
    } catch {
      throw new SettingsTransactionError(
        "Settings persistence and rollback failed; retained preimage requires recovery and scans must stay paused",
        false,
      );
    }
    throw new SettingsTransactionError(
      `Settings were not saved; preimage restored: ${error instanceof Error ? error.message : String(error)}`,
      true,
    );
  }
}

export function recoverSettings(io: SettingsIO, admission?: QaWriteAdmission): Promise<void> {
  return serialize(io, () => recoverUnlocked(io), admission);
}
export function persistSettings(
  io: SettingsIO,
  input: Config,
  filings?: Record<string, ReportType>,
  expected?: SettingsExpected,
  setupPlan?: SettingsSetupPlan,
  admission?: QaWriteAdmission,
): Promise<UnitConfig> {
  return serialize(io, () => persistUnlocked(io, input, filings, expected, setupPlan), admission);
}
