import { assertQaWriteAdmission, type QaWriteAdmission } from "./qa-write-barrier";
import type { ReportType } from "./qa-data";
import { parseFilings, SETTINGS_JOURNAL } from "./qa-settings-transaction";

export const FILING_HISTORY_KEY = "qa-filing-history-v1";
export interface Filing {
  id: string;
  type: ReportType;
  previous: ReportType | undefined;
  at: number;
  batchId?: number;
  note?: string;
}
export function parseFilingHistory(text: string | null): Filing[] {
  if (text === null) return [];
  if (new TextEncoder().encode(text).length > 2 * 1024 * 1024)
    throw new Error("Filing history exceeds the supported limit");
  const raw = JSON.parse(text);
  if (
    !raw ||
    Object.keys(raw).sort().join() !== "coverage,entries,version" ||
    raw.version !== 1 ||
    raw.coverage !== "available-since-upgrade" ||
    !Array.isArray(raw.entries) ||
    raw.entries.length > 10000
  )
    throw new Error("Filing history is unreadable; nothing restored");
  return raw.entries.map((e: Record<string, unknown>) => {
    if (
      !e ||
      typeof e !== "object" ||
      Array.isArray(e) ||
      Object.keys(e).some(
        (k) => !["id", "type", "previous", "at", "batchId", "note"].includes(k),
      ) ||
      typeof e["id"] !== "string" ||
      !e["id"].length ||
      e["id"].length > 4096 ||
      typeof e["type"] !== "string" ||
      !["Daily", "Monthly", "Other"].includes(e["type"]) ||
      (e["previous"] !== undefined &&
        (typeof e["previous"] !== "string" ||
          !["Daily", "Monthly", "Other"].includes(e["previous"]))) ||
      (e["note"] !== undefined &&
        (typeof e["note"] !== "string" ||
          !e["note"].trim() ||
          e["note"].length > 300 ||
          Array.from(e["note"]).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))) ||
      !Number.isSafeInteger(e["at"]) ||
      (e["at"] as number) < 0 ||
      (e["batchId"] !== undefined &&
        (!Number.isSafeInteger(e["batchId"]) || (e["batchId"] as number) < 1))
    )
      throw new Error("Invalid filing history entry; nothing restored");
    return {
      id: e["id"],
      type: e["type"] as ReportType,
      previous: e["previous"] as ReportType | undefined,
      at: e["at"] as number,
      ...(typeof e["note"] === "string" ? { note: e["note"] } : {}),
      ...(e["batchId"] === undefined ? {} : { batchId: e["batchId"] as number }),
    };
  });
}
export function filingHistoryText(entries: Filing[]): string {
  const text = JSON.stringify({ version: 1, coverage: "available-since-upgrade", entries });
  parseFilingHistory(text);
  return text;
}
/** Existing local metadata recovery unit; decisions and available undo commit together. */
export function commitFilings(
  next: Record<string, ReportType>,
  expected: Record<string, ReportType>,
  admission: QaWriteAdmission,
  history: Filing[] = [],
  expectedHistory: Filing[] = [],
): Record<string, ReportType> {
  assertQaWriteAdmission(admission);
  if (localStorage.getItem(SETTINGS_JOURNAL)) throw new Error("Settings recovery is pending");
  const pre = {
    filings: localStorage.getItem("qa-filings"),
    history: localStorage.getItem(FILING_HISTORY_KEY),
  };
  const saved = parseFilings(pre.filings),
    ids = Object.keys(saved);
  if (
    ids.length !== Object.keys(expected).length ||
    ids.some((id) => !Object.hasOwn(expected, id) || saved[id] !== expected[id]) ||
    JSON.stringify(parseFilingHistory(pre.history)) !== JSON.stringify(expectedHistory)
  )
    throw new Error("Saved decisions/history changed; reload before retrying");
  const checked = parseFilings(JSON.stringify(next));
  const target = { filings: JSON.stringify(checked), history: filingHistoryText(history) };
  const journal = JSON.stringify({ version: 4, kind: "filings", pre, target });
  try {
    localStorage.setItem(SETTINGS_JOURNAL, journal);
    if (localStorage.getItem(SETTINGS_JOURNAL) !== journal)
      throw new Error("Filing journal readback failed");
    localStorage.setItem("qa-filings", target.filings);
    localStorage.setItem(FILING_HISTORY_KEY, target.history);
    if (
      localStorage.getItem("qa-filings") !== target.filings ||
      localStorage.getItem(FILING_HISTORY_KEY) !== target.history
    )
      throw new Error("Filing/history readback failed");
    localStorage.removeItem(SETTINGS_JOURNAL);
    if (localStorage.getItem(SETTINGS_JOURNAL) !== null)
      throw new Error("Filing journal cleanup failed");
    return checked;
  } catch (error) {
    // Never overwrite unrelated/newer bytes. The journal stays if rollback cannot finish.
    for (const [key, before, after] of [
      ["qa-filings", pre.filings, target.filings],
      [FILING_HISTORY_KEY, pre.history, target.history],
    ] as const) {
      const current = localStorage.getItem(key);
      if (current !== before && current !== after)
        throw new Error("Filing recovery conflict; scans paused");
      if (current !== before) {
        if (before === null) localStorage.removeItem(key);
        else localStorage.setItem(key, before);
      }
      if (localStorage.getItem(key) !== before)
        throw new Error("Filing rollback failed; scans paused");
    }
    if (localStorage.getItem(SETTINGS_JOURNAL) === journal)
      localStorage.removeItem(SETTINGS_JOURNAL);
    throw error;
  }
}
