import { useCallback, useEffect, useRef, useState } from "react";
import { desktop } from "./qa-desktop";
import type { FailedImport } from "./qa-import-failure";
import { log } from "./qa-logger";
import { withQaWriteAdmission } from "./qa-write-barrier";

const failureKey = (failure: FailedImport) =>
  failure.inboxToken ? JSON.stringify([failure.id, failure.inboxToken]) : failure.id;

/** The import issues shown in Review, including the unreadable PDFs kept in the Review Inbox. */
export function useImportFailures(changed: () => void) {
  const [failedImports, setFailedImportState] = useState<FailedImport[]>([]);
  const failuresRef = useRef<FailedImport[]>([]);
  const setFailedImports = useCallback(
    (next: FailedImport[] | ((current: FailedImport[]) => FailedImport[])) => {
      changed();
      failuresRef.current = typeof next === "function" ? next(failuresRef.current) : next;
      setFailedImportState(failuresRef.current);
    },
    [changed],
  );
  const [inboxError, setInboxError] = useState(false);
  const inboxLoaded = useRef(false),
    inboxErrorRef = useRef(false);
  const reviewedIds = useRef(new Set<string>());
  const addFailedImport = useCallback(
    (failure: FailedImport) => {
      if (reviewedIds.current.has(failureKey(failure))) return;
      // Once its model can be read, an earlier "not matched" entry for the same file is out of date.
      const outdated = (entry: FailedImport) =>
        failure.code === "wrong-scanner" &&
        entry.archived &&
        entry.code === "scanner-unrecognized" &&
        entry.binding?.sourceId === failure.binding?.sourceId &&
        entry.binding?.relativePath === failure.binding?.relativePath;
      setFailedImports((current) => {
        const kept = current.filter((entry) => !outdated(entry));
        return kept.some(({ id }) => id === failure.id)
          ? kept.map((entry) => (entry.id === failure.id ? failure : entry))
          : [failure, ...kept];
      });
    },
    [setFailedImports],
  );
  const keepSourceIssues = useCallback(
    (sourceId: string, current: ReadonlySet<string>, unread: readonly string[]) => {
      const unchecked = (file: string) =>
        unread.some((path) => file.startsWith(path) && /^[\\/]/.test(file.slice(path.length)));
      // Preserved PDFs and recovery warnings are never cleared by a scan.
      const resolved = (entry: FailedImport) =>
        entry.binding?.sourceId === sourceId &&
        !entry.archived &&
        !entry.recovery &&
        !entry.original &&
        !current.has(entry.id) &&
        !unchecked(entry.binding.relativePath ?? "");
      if (failuresRef.current.some(resolved))
        setFailedImports((entries) => entries.filter((entry) => !resolved(entry)));
    },
    [setFailedImports],
  );
  const refreshStoredFailures = useCallback(async () => {
    const bridge = desktop(),
      stored = failuresRef.current.filter((e) => e.archived).map((e) => e.id);
    if (!bridge || !stored.length) return;
    // Only a PDF the program confirms as read leaves the list. One it cannot check stays.
    const read = new Set(await bridge.settledFailedImports(stored));
    const settled = (e: FailedImport) => e.archived && read.has(e.id);
    if (failuresRef.current.some(settled))
      setFailedImports((entries) => entries.filter((e) => !settled(e)));
  }, [setFailedImports]);
  const markFailedImportReviewed = async (failure: FailedImport) =>
    withQaWriteAdmission(async () => {
      if (failure.archived || failure.recovery) {
        const bridge = desktop();
        if (!bridge) throw new Error("Native Inbox acknowledgement is unavailable");
        await bridge.reviewFailedImport(failure.id, failure.inboxToken ?? failure.recovery?.token);
      }
      changed();
      reviewedIds.current.add(failureKey(failure));
      setFailedImports((current) =>
        current.filter((entry) => failureKey(entry) !== failureKey(failure)),
      );
    });
  useEffect(() => {
    let active = true;
    const bridge = desktop();
    if (!bridge) {
      changed();
      inboxLoaded.current = true;
    }
    void (
      bridge
        ? withQaWriteAdmission(async () => {
            const entries = await bridge.listFailedImports();
            if (!active) return;
            for (const entry of entries.sort((a, b) => a.at.localeCompare(b.at)))
              addFailedImport(entry);
            changed();
            inboxLoaded.current = true;
          })
        : Promise.resolve()
    ).catch(() => {
      if (active) {
        changed();
        inboxErrorRef.current = true;
        setInboxError(true);
      }
      log("error", "folder", "Could not load the Review Inbox; recovery status unknown");
    });
    return () => {
      active = false;
    };
  }, [addFailedImport, changed]);
  return {
    failedImports,
    failuresRef,
    reviewedIds,
    inboxError,
    inboxErrorRef,
    inboxLoaded,
    addFailedImport,
    keepSourceIssues,
    refreshStoredFailures,
    markFailedImportReviewed,
  };
}
