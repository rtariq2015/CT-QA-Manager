import { insertReport } from "./qa-report-insert";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Context,
  type ReactNode,
} from "react";
import { newestFirst, type Report } from "./qa-data";
import { linkPortableFolders } from "./qa-portable-folders";
import { desktop } from "./qa-desktop";
import {
  parseFilings,
  persistSettings,
  SettingsConflictError,
  SettingsTransactionError,
} from "./qa-settings-transaction";
import { assignment, reconcileConfig } from "./qa-identity";
import { pauseImports, resumeImports, waitForImports } from "./qa-import-gate";
import { getConnection, getLog, log } from "./qa-logger";
import { capturePortableSnapshot as captureSnapshot } from "./qa-portable-capture";
import { normalizeConfig, SETTINGS_KEY, type Config, type UnitConfig } from "./qa-settings";
import { settingsBaseToken } from "./qa-setup";
import { StoreAlerts } from "./qa-store-alerts";
import { useImportFailures } from "./qa-store-failures";
import { useFilingActions, useFilingRecord } from "./qa-store-filing";
import { filedReport, useReportLibrary } from "./qa-store-reports";
import { rereadSavedReports } from "./qa-store-reread";
import { loadSavedState, persistenceIO } from "./qa-store-startup";
import type { Filings, Store } from "./qa-store-types";
import { useAppearance, useCalendar } from "./qa-store-view";
import { reviewReason } from "./qa-triage";
import {
  holdQaWrites,
  invalidateQaWrites,
  qaCommit,
  qaCommitInProgress,
  withQaWriteAdmission,
  type QaWriteAdmission,
} from "./qa-write-barrier";

// Keep one context across hot reloads so pages never lose the provider.
const g = globalThis as { __qaCtx?: Context<Store | null> };
const Ctx = g.__qaCtx ?? (g.__qaCtx = createContext<Store | null>(null));

export function QaProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<UnitConfig>(() =>
    normalizeConfig({ sources: [], dueDay: 10, days: "every", sync: "launch" }),
  );
  const configRef = useRef(config);
  const generation = useRef(0);
  const changed = useCallback(() => {
    generation.current++;
    invalidateQaWrites();
  }, []);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      changed();
      alive.current = false;
    };
  }, [changed]);
  const installConfig = useCallback(
    (next: UnitConfig) => {
      changed();
      configRef.current = next;
      setConfig(next);
    },
    [changed],
  );
  const [settingsReady, setSettingsReady] = useState(false);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [reloadRequired, setReloadRequired] = useState(false);
  const reloadRequiredRef = useRef(false);
  const configInstalled = useRef(false);
  const settingsWriting = useRef(false);
  const bootPromise = useRef<Promise<void> | null>(null);
  const record = useFilingRecord(changed);
  const { overrides, currentOverrides, setOverrides, installHistory } = record;
  const { nextBatchId, filingError, filingErrorRef, setFilingError } = record;
  const failures = useImportFailures(changed);
  const { localReports, reportsRef, setLocalReports, projectReports, currentReports } =
    useReportLibrary(changed, configRef, currentOverrides);
  const [catalogReadyForScan, setCatalogReadyForScanState] = useState(false);
  const catalogReadyRef = useRef(false);
  const setCatalogReadyForScan = useCallback(
    (next: boolean) => {
      changed();
      catalogReadyRef.current = next;
      setCatalogReadyForScanState(next);
    },
    [changed],
  );
  const requireReload = useCallback(() => {
    reloadRequiredRef.current = true;
    settingsWriting.current = true;
    pauseImports();
    setReloadRequired(true);
    setSettingsReady(false);
    setCatalogReadyForScan(false);
  }, [setCatalogReadyForScan]);
  const [loaded, setLoaded] = useState(false);

  const bootActive = useRef(false);
  useEffect(() => {
    let active = true;
    bootActive.current = true;
    pauseImports();
    bootPromise.current ??= withQaWriteAdmission(async (admission) => {
      const saved = await loadSavedState(admission);
      if (bootActive.current) {
        installConfig(saved.config);
        configInstalled.current = true;
        setOverrides(saved.filings);
        installHistory(saved.history);
        nextBatchId.current = Math.max(0, ...saved.history.map((h) => h.batchId ?? 0));
        setLocalReports(saved.reports);
        setLoaded(true);
        setSettingsReady(true);
        window.dispatchEvent(new Event("ctqa:settings"));
      }
    });
    void bootPromise.current.catch((error) => {
      if (!active) return;
      if (error instanceof SettingsConflictError) requireReload();
      else setStartupError(error instanceof Error ? error.message : String(error));
    });
    return () => {
      active = false;
      bootActive.current = false;
    };
  }, [setOverrides, requireReload, installConfig, setLocalReports, installHistory, nextBatchId]);
  const appearance = useAppearance();
  const calendar = useCalendar(configRef, configInstalled, requireReload);
  useEffect(() => {
    if (!window.ctqaPortableEnabled) return;
    let shutdownHold: Awaited<ReturnType<typeof holdQaWrites>> | undefined;
    const shutdown = async () => {
      pauseImports();
      try {
        await waitForImports();
        shutdownHold ??= await holdQaWrites();
        localStorage.setItem("qa-log", JSON.stringify(getLog()));
        localStorage.setItem("qa-folder-checks", JSON.stringify(getConnection().checks));
        if (window.ctqaFlushPortableState?.() !== true)
          throw new Error("QA_STATE_SHUTDOWN_PENDING");
        return true;
      } catch {
        setStartupError(
          "QA state has not finished saving. Keep the folder in place and resolve storage/recovery before closing or copying.",
        );
        setSettingsReady(false);
        setCatalogReadyForScan(false);
        throw new Error("QA_STATE_SHUTDOWN_PENDING");
      }
    };
    window.ctqaPrepareShutdown = shutdown;
    return () => {
      if (window.ctqaPrepareShutdown === shutdown) delete window.ctqaPrepareShutdown;
      shutdownHold?.release();
    };
  }, [setCatalogReadyForScan]);

  const reports = useMemo(
    () => projectReports(localReports, overrides, config),
    [projectReports, localReports, overrides, config],
  );
  const pending = useMemo(() => reports.filter((r) => r.needsReview), [reports]);

  useEffect(() => {
    if (settingsReady && loaded && !startupError && !filingErrorRef.current && !reloadRequired)
      resumeImports(config);
    else pauseImports();
  }, [settingsReady, loaded, startupError, filingError, filingErrorRef, reloadRequired, config]);
  const [filingBusy, setFilingBusy] = useState(false);
  const writingArchive = useRef(false);
  const blocked = useCallback(
    () =>
      configRef.current !== config ||
      !settingsReady ||
      !loaded ||
      Boolean(startupError) ||
      settingsWriting.current ||
      writingArchive.current,
    [config, settingsReady, loaded, startupError],
  );
  const { file, fileMatching, undo, restoreFilings } = useFilingActions(
    record,
    currentReports,
    blocked,
  );

  const startupFilingStarted = useRef(false);
  useEffect(() => {
    if (!settingsReady || startupError || !loaded || filingBusy || startupFilingStarted.current)
      return;
    startupFilingStarted.current = true;
    const organize = () =>
      withQaWriteAdmission(() =>
        rereadSavedReports({
          storedReports: () => reportsRef.current,
          currentOverrides,
          setLocalReports,
          busy: (active) => {
            writingArchive.current = active;
            setFilingBusy(active);
          },
        }),
      );
    void organize()
      .catch(() => log("error", "filing", "Could not start automatic catalog filing"))
      .finally(() => setCatalogReadyForScan(true));
  }, [
    settingsReady,
    startupError,
    loaded,
    filingBusy,
    currentReports,
    currentOverrides,
    setLocalReports,
    setCatalogReadyForScan,
  ]);

  const classifyReport = useCallback(
    (report: Report) => filedReport(report, currentOverrides.current),
    [currentOverrides],
  );
  const addReport = useCallback(
    (report: Report) => {
      const filed = classifyReport(report);
      const reused = reportsRef.current.some((saved) => saved.id === report.id);
      const action = reused
        ? `reused existing report${filed.needsReview ? `; review still required: ${reviewReason(filed) ?? "needs a look"}` : `; filed as ${filed.type}`}`
        : filed.needsReview
          ? `sent to Review: ${reviewReason(filed) ?? "needs a look"}`
          : `${filed.autoFiled ? "auto-filed" : "filed"} as ${filed.type}`;
      log(filed.needsReview ? "warning" : "info", "filing", `${report.fileName} ${action}`);
      setLocalReports((reports) => insertReport(reports, report));
      return filed;
    },
    [classifyReport, setLocalReports, reportsRef],
  );

  const saveConfig = async (
    input: Config,
    filings?: Filings,
    expectedBase?: string,
    admission?: QaWriteAdmission,
  ): Promise<UnitConfig> => {
    if (!admission) {
      if (qaCommitInProgress()) throw new Error("WRITE_REENTRANT");
      const requestedBase = expectedBase ?? settingsBaseToken(configRef.current);
      return withQaWriteAdmission((token) => saveConfig(input, filings, requestedBase, token));
    }
    if (reloadRequiredRef.current)
      throw new Error(
        "Reload required before saving settings. Pending edits are not saved by Cancel.",
      );
    if (!settingsReady || settingsWriting.current || writingArchive.current)
      throw new Error("Settings recovery or another transaction is active");
    let registryMatches = false;
    try {
      const text = localStorage.getItem(SETTINGS_KEY);
      registryMatches = Boolean(
        text && settingsBaseToken(JSON.parse(text)) === settingsBaseToken(configRef.current),
      );
    } catch {
      /* refuse unverified external settings */
    }
    if (!registryMatches) {
      requireReload();
      throw new SettingsConflictError();
    }
    const base = expectedBase ?? settingsBaseToken(configRef.current);
    if (settingsBaseToken(configRef.current) !== base) throw new SettingsConflictError();
    let next = reconcileConfig(configRef.current, input, reportsRef.current);
    if (filings !== undefined) parseFilings(JSON.stringify(filings));
    pauseImports();
    settingsWriting.current = true;
    setSettingsReady(false);
    setCatalogReadyForScan(false);
    window.dispatchEvent(new Event("ctqa:identity-paused"));
    let resumeSafe = false;
    try {
      await waitForImports();
      const discovered = (await desktop()?.listCatalog()) ?? [];
      if (settingsBaseToken(configRef.current) !== base) throw new SettingsConflictError();
      reconcileConfig(configRef.current, next, discovered);
      next = await linkPortableFolders(next, false);
      await persistSettings(persistenceIO(admission), next, filings, { base }, admission);
      setLocalReports((current) => {
        const known = new Set(current.map((r) => r.id)),
          additional = discovered.filter((r) => !known.has(r.id));
        return additional.length ? [...current, ...additional].sort(newestFirst) : current;
      });
      installConfig(next);
      if (filings !== undefined) {
        setOverrides(parseFilings(JSON.stringify(filings)));
        installHistory([]);
        setFilingError(null);
      }
      if (!filingErrorRef.current && !reloadRequiredRef.current) resumeImports(next);
      else pauseImports();
      setSettingsReady(!reloadRequiredRef.current);
      setCatalogReadyForScan(!reloadRequiredRef.current);
      resumeSafe = !reloadRequiredRef.current;
      window.dispatchEvent(new Event("ctqa:settings"));
      return next;
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        requireReload();
      } else if (
        error instanceof SettingsTransactionError &&
        error.recovered &&
        !reloadRequiredRef.current
      ) {
        if (!filingErrorRef.current) resumeImports(configRef.current);
        else pauseImports();
        setSettingsReady(true);
        setCatalogReadyForScan(true);
        resumeSafe = true;
      } else setStartupError(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      settingsWriting.current = !resumeSafe;
    }
  };
  const value: Store = {
    config,
    capturePortableSnapshot: (options = {}) => {
      const bridge = desktop();
      if (!bridge) return Promise.reject(new Error("CAPTURE_UNAVAILABLE"));
      return captureSnapshot(
        {
          bridge,
          current: () => ({
            ready:
              alive.current &&
              configInstalled.current &&
              catalogReadyRef.current &&
              failures.inboxLoaded.current &&
              !failures.inboxErrorRef.current &&
              !settingsWriting.current &&
              !writingArchive.current &&
              !filingErrorRef.current &&
              !reloadRequiredRef.current,
            generation: generation.current,
            config: configRef.current,
            reports: reportsRef.current,
            failures: failures.failuresRef.current,
            reviewed: [...failures.reviewedIds.current],
            filings: currentOverrides.current,
            history: record.currentHistory.current.map((h) => ({
              id: h.id,
              type: h.type,
              at: h.at,
              ...(h.previous === undefined ? {} : { previous: h.previous }),
              ...(h.note === undefined ? {} : { note: h.note }),
              ...(h.batchId === undefined ? {} : { batchId: h.batchId }),
            })),
          }),
          uncertain: () => {
            changed();
            settingsWriting.current = true;
            pauseImports();
            setSettingsReady(false);
            setCatalogReadyForScan(false);
            setStartupError("Capture cleanup is uncertain; reload required before further changes");
          },
        },
        options,
      );
    },
    settingsReady,
    startupError,
    reloadRequired,
    saveConfig,
    assignReport: async (reportId, unitId) => {
      if (qaCommitInProgress()) throw new Error("WRITE_REENTRANT");
      await withQaWriteAdmission(async (admission) => {
        const report = reportsRef.current.find((r) => r.id === reportId);
        if (!report) throw new Error("Report not found");
        await saveConfig(
          assignment(configRef.current, report, unitId),
          undefined,
          undefined,
          admission,
        );
      });
    },
    ...calendar,
    reports,
    latestReports: currentReports,
    storedReport: (id) => reportsRef.current.find((report) => report.id === id),
    classifyReport,
    addReport,
    pending,
    failedImports: failures.failedImports,
    addFailedImport: failures.addFailedImport,
    keepSourceIssues: failures.keepSourceIssues,
    refreshStoredFailures: failures.refreshStoredFailures,
    markFailedImportReviewed: failures.markFailedImportReviewed,
    file,
    catalogReadyForScan:
      catalogReadyForScan && settingsReady && !startupError && !filingError && !reloadRequired,
    filingError,
    fileMatching,
    undo,
    filingBusy,
    history: record.history,
    lastFiling: record.history[0],
    ...appearance,
    overrides,
    restoreFilings,
  };
  return (
    <Ctx.Provider value={value}>
      <StoreAlerts
        reloadRequired={reloadRequired}
        startupError={startupError}
        filingError={filingError}
        inboxError={failures.inboxError}
        failedImports={failures.failedImports}
      />
      {children}
    </Ctx.Provider>
  );
}

export function useQa() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useQa outside QaProvider");
  return v;
}

/** Explicit dependency boundary for non-shipping data-source integration tests.
 * The normal QaProvider and its persistence are unchanged. */
export function QaStoreBoundary({ value, children }: { value: Store; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
