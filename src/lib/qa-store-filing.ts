import { useCallback, useRef, useState } from "react";
import type { Report, ReportType } from "./qa-data";
import { commitFilings, type Filing } from "./qa-filings";
import { pauseImports } from "./qa-import-gate";
import { log } from "./qa-logger";
import { reviewMatchKey } from "./qa-review-matching";
import type { Filings } from "./qa-store-types";
import {
  qaCommit,
  qaCommitInProgress,
  withQaWriteAdmission,
  type QaWriteAdmission,
} from "./qa-write-barrier";

/** The saved filing decisions and their history. `writeFilings` is the only way to change them. */
export function useFilingRecord(changed: () => void) {
  const [filingError, setFilingErrorState] = useState<string | null>(null);
  const filingErrorRef = useRef<string | null>(null);
  const setFilingError = useCallback(
    (next: string | null) => {
      changed();
      filingErrorRef.current = next;
      setFilingErrorState(next);
    },
    [changed],
  );
  const filingWriting = useRef(false);
  const [overrides, setOverrideState] = useState<Filings>({});
  const currentOverrides = useRef<Filings>({});
  const [history, setHistory] = useState<Filing[]>([]);
  const currentHistory = useRef<Filing[]>([]);
  const installHistory = useCallback(
    (next: Filing[]) => {
      changed();
      currentHistory.current = next;
      setHistory(next);
    },
    [changed],
  );
  const setOverrides = useCallback(
    (next: Filings | ((prev: Filings) => Filings)) => {
      changed();
      currentOverrides.current = typeof next === "function" ? next(currentOverrides.current) : next;
      setOverrideState(currentOverrides.current);
    },
    [changed],
  );
  const writeFilings = useCallback(
    async (next: Filings, admission: QaWriteAdmission, nextHistory: Filing[]) => {
      if (filingWriting.current) return false;
      filingWriting.current = true;
      try {
        qaCommit(admission, () => {
          const committed = commitFilings(
            next,
            currentOverrides.current,
            admission,
            nextHistory,
            currentHistory.current,
          );
          setOverrides(committed);
          installHistory(nextHistory);
          setFilingError(null);
        });
        return true;
      } catch {
        qaCommit(admission, () => {
          pauseImports();
          setFilingError(
            "Filing decisions could not be saved. No change was applied in this view. Source scans are paused. Check storage access, or reload if saved decisions changed, before retrying.",
          );
          log(
            "error",
            "filing",
            "Filing persistence failed; previous decisions and history retained",
          );
        });
        return false;
      } finally {
        filingWriting.current = false;
      }
    },
    [setOverrides, setFilingError, installHistory],
  );
  const nextBatchId = useRef(0);
  return {
    overrides,
    currentOverrides,
    setOverrides,
    history,
    currentHistory,
    installHistory,
    nextBatchId,
    filingError,
    filingErrorRef,
    setFilingError,
    writeFilings,
  };
}

/** Filing, matching and undo. `blocked` says whether decisions may be changed right now. */
export function useFilingActions(
  {
    currentOverrides,
    currentHistory,
    nextBatchId,
    writeFilings,
  }: Pick<
    ReturnType<typeof useFilingRecord>,
    "currentOverrides" | "currentHistory" | "nextBatchId" | "writeFilings"
  >,
  currentReports: () => Report[],
  blocked: () => boolean,
) {
  const file = useCallback(
    async (id: string, type: ReportType, acknowledged = false, note?: string) => {
      if (qaCommitInProgress()) return false;
      return withQaWriteAdmission(async (admission) => {
        const report = currentReports().find((r) => r.id === id);
        if (!report || blocked()) return false;
        const before = currentOverrides.current;
        const previous = Object.hasOwn(before, id) ? before[id] : undefined;
        if (
          !(await writeFilings({ ...before, [id]: type }, admission, [
            { id, type, previous, at: Date.now(), ...(note?.trim() ? { note: note.trim() } : {}) },
            ...currentHistory.current,
          ]))
        )
          return false;
        qaCommit(admission, () => {
          log(
            "info",
            "filing",
            `${report.fileName} ${acknowledged ? "acknowledged as" : "filed as"} ${type}`,
          );
        });
        return true;
      });
    },
    [blocked, currentReports, writeFilings, currentOverrides, currentHistory],
  );
  const fileMatching = useCallback(
    async (ids: string[], matchKey: string, type: ReportType) => {
      if (qaCommitInProgress()) return { filed: 0, stopped: true };
      return withQaWriteAdmission(async (admission) => {
        const selected = [...new Set(ids)];
        const byId = new Map(currentReports().map((report) => [report.id, report]));
        const matches = (id: string) => byId.get(id);
        const isMatch = (report: Report | undefined): report is Report =>
          Boolean(
            report &&
            !Object.hasOwn(currentOverrides.current, report.id) &&
            reviewMatchKey(report) === matchKey,
          );
        if (
          blocked() ||
          selected.length < 2 ||
          !matchKey ||
          !selected.every((id) => isMatch(matches(id)))
        ) {
          return { filed: 0, stopped: true };
        }
        const next = { ...currentOverrides.current };
        for (const id of selected) next[id] = type;
        const batchId = nextBatchId.current + 1;
        const entries: Filing[] = [...selected]
          .reverse()
          .map((id) => ({ id, type, previous: undefined, at: Date.now(), batchId }));
        if (!(await writeFilings(next, admission, [...entries, ...currentHistory.current])))
          return { filed: 0, stopped: true };
        nextBatchId.current = batchId;
        qaCommit(admission, () => {
          log("info", "filing", `${selected.length} matching reports filed as ${type}`);
        });
        return { filed: selected.length, stopped: false, batchId };
      });
    },
    [blocked, currentReports, writeFilings, currentOverrides, currentHistory, nextBatchId],
  );
  const undo = useCallback(
    async (expectedBatchId?: number) => {
      if (qaCommitInProgress()) return;
      return withQaWriteAdmission(async (admission) => {
        const last = currentHistory.current[0];
        if (
          !last ||
          blocked() ||
          (expectedBatchId !== undefined && last.batchId !== expectedBatchId)
        )
          return;
        const filings =
          last.batchId === undefined
            ? [last]
            : currentHistory.current.filter((item) => item.batchId === last.batchId);
        let next = { ...currentOverrides.current };
        for (const filing of filings) {
          if (!Object.hasOwn(next, filing.id) || next[filing.id] !== filing.type) return;
          if (filing.previous !== undefined) next = { ...next, [filing.id]: filing.previous };
          else delete next[filing.id];
        }
        if (
          !(await writeFilings(
            next,
            admission,
            currentHistory.current.filter((item) => !filings.includes(item)),
          ))
        )
          return;
        qaCommit(admission, () => {
          log("info", "filing", `Undid ${filings.length} filing decisions`);
        });
        return last;
      });
    },
    [blocked, writeFilings, currentOverrides, currentHistory],
  );
  const restoreFilings = async (f: Filings) => {
    if (qaCommitInProgress()) return false;
    return withQaWriteAdmission(async (admission) => {
      if (blocked()) return false;
      if (!(await writeFilings(f, admission, []))) return false;
      qaCommit(admission, () => {
        log("info", "settings", `Filing decisions restored: ${Object.keys(f).length}`);
      });
      return true;
    });
  };
  return { file, fileMatching, undo, restoreFilings };
}
