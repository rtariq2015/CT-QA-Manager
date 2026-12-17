import { capturePortableSnapshot as captureSnapshot } from "./qa-portable-capture";
import type { VerifiedPortableSnapshot } from "./qa-portable-snapshot";
import {
  withQaWriteAdmission,
  qaCommit,
  qaCommitInProgress,
  invalidateQaWrites,
  holdQaWrites,
  type QaWriteAdmission,
} from "./qa-write-barrier";
import {
  validateAssignmentEvidence,
  validatePrintedIdentity,
} from "../../electron/unit-schema.mjs";
import { commitFilings, parseFilingHistory, FILING_HISTORY_KEY, type Filing } from "./qa-filings";
import { pauseImports, resumeImports, waitForImports } from "./qa-import-gate";
import {
  parseFilings,
  persistSettings,
  recoverSettings,
  SettingsTransactionError,
  type SettingsIO,
  type SettingsSetupPlan,
  SettingsConflictError,
  browserSettingsLock,
} from "./qa-settings-transaction";
import { settingsBaseToken } from "./qa-setup";
import { assignment, effectiveIdentity, reconcileConfig } from "./qa-identity";
import type { FailedImport } from "./qa-import-failure";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Context,
} from "react";
import { startScan } from "./qa-scan-log";
import { reviewMatchKey } from "./qa-review-matching";
import { reviewReason, triage } from "./qa-triage";
import { saveArchivedReport } from "./qa-library";
import { desktop } from "./qa-desktop";
import { log, getLog, getConnection, subscribe } from "./qa-logger";
import { needsParserRefresh } from "./qa-parser-upgrade";
import { localDate, newestFirst, type Report, type ReportType } from "./qa-data";
import {
  DEFAULT,
  normalizeConfig,
  portableConfig,
  buildSettingsJson,
  parseSettingsJson,
  SETTINGS_KEY,
  type UnitConfig,
  type Config,
} from "./qa-settings";

type Filings = Record<string, ReportType>;
type Schedule = Pick<Config, "days" | "dueDay">;
const failureKey = (failure: FailedImport) =>
  failure.inboxToken ? JSON.stringify([failure.id, failure.inboxToken]) : failure.id;
// Every existing report key is retained; its spelling is not evidence of synthetic data.

function filedReport(report: Report, filings: Filings): Report {
  const type = Object.hasOwn(filings, report.id) ? filings[report.id] : undefined;
  return type ? { ...report, type, needsReview: false, autoFiled: false } : triage(report);
}

interface Store {
  config: UnitConfig;
  capturePortableSnapshot: (options?: {
    signal?: AbortSignal;
  }) => Promise<VerifiedPortableSnapshot>;
  settingsReady: boolean;
  startupError: string | null;
  reloadRequired: boolean;
  saveConfig: (
    config: Config,
    filings?: Filings,
    expectedBase?: string,
    setupPlan?: SettingsSetupPlan,
    admission?: QaWriteAdmission,
  ) => Promise<UnitConfig>;
  assignReport: (reportId: string, unitId: string) => Promise<void>;
  today: string;
  schedule: Schedule;
  reports: Report[];
  /** Every report read so far. During a folder scan `reports` follows up to half a second later. */
  latestReports: () => Report[];
  classifyReport: (report: Report) => Report;
  addReport: (report: Report) => Report;
  pending: Report[];
  failedImports: FailedImport[];
  addFailedImport: (failure: FailedImport) => void;
  /**
   * After a complete folder scan, drops that folder's warnings which no longer apply. Warnings
   * below a path in `unread` stay, because that part of the folder was not checked.
   */
  keepSourceIssues: (
    sourceId: string,
    current: ReadonlySet<string>,
    unread: readonly string[],
  ) => void;
  /** Drops stored unreadable PDFs that have since been read and saved. */
  refreshStoredFailures: () => Promise<void>;
  markFailedImportReviewed: (failure: FailedImport) => Promise<void>;
  file: (id: string, type: ReportType) => Promise<boolean>;
  catalogReadyForScan: boolean;
  fileMatching: (
    ids: string[],
    matchKey: string,
    type: ReportType,
  ) => Promise<{ filed: number; stopped: boolean; batchId?: number }>;
  undo: (expectedBatchId?: number) => Promise<Filing | undefined>;
  filingBusy: boolean;
  lastFiling: Filing | undefined;
  history: Filing[];
  theme: "light" | "dark";
  toggleTheme: () => void;
  compact: boolean;
  toggleCompact: () => void;
  overrides: Record<string, ReportType>;
  restoreFilings: (f: Record<string, ReportType>) => Promise<boolean>;
}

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
  const settingsWriting = useRef(false);
  const persistenceIO = (admission?: QaWriteAdmission): SettingsIO => {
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
            ...(bridge.beginSetup && bridge.commitSetup && bridge.recoverSetup && bridge.finishSetup
              ? {
                  setup: {
                    assertSetupAvailable: async () => {
                      if (!bridge.assertSetupAvailable)
                        throw new Error(
                          "Native setup availability cannot be verified; recovery remains paused",
                        );
                      await bridge.assertSetupAvailable();
                    },
                    beginSetup: bridge.beginSetup.bind(bridge),
                    commitSetup: bridge.commitSetup.bind(bridge),
                    recoverSetup: bridge.recoverSetup.bind(bridge),
                    finishSetup: bridge.finishSetup.bind(bridge),
                  },
                }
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
  const bootPromise = useRef<Promise<{
    config: UnitConfig;
    filings: Filings;
    reports: Report[];
  }> | null>(null);
  const [clockDay, setClockDay] = useState("");
  const [schedule, setSchedule] = useState<Schedule>(DEFAULT);
  const [overrides, setOverrideState] = useState<Filings>({});
  const currentOverrides = useRef<Filings>({});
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
      before = new Set(failuresRef.current.filter((e) => e.archived).map((e) => e.id));
    if (!bridge || !before.size) return;
    await withQaWriteAdmission(async () => {
      const stored = new Set((await bridge.listFailedImports()).map((e) => e.id));
      const settled = (e: FailedImport) => e.archived && before.has(e.id) && !stored.has(e.id);
      if (failuresRef.current.some(settled))
        setFailedImports((entries) => entries.filter((e) => !settled(e)));
    });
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
  const [localReports, setReportState] = useState<Report[]>([]);
  const reportsRef = useRef<Report[]>([]);
  const publishTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const publishReports = useCallback(() => {
    clearTimeout(publishTimer.current);
    publishTimer.current = undefined;
    setReportState(reportsRef.current);
  }, []);
  const setLocalReports = useCallback(
    (next: Report[] | ((current: Report[]) => Report[])) => {
      changed();
      reportsRef.current = typeof next === "function" ? next(reportsRef.current) : next;
      // A desktop folder scan adds reports faster than the pages can usefully redraw. The
      // record above is always current; the pages catch up twice a second and when it ends.
      if (!desktop() || getConnection().state !== "reading") publishReports();
      else publishTimer.current ??= setTimeout(publishReports, 500);
    },
    [changed, publishReports],
  );
  useEffect(() => {
    const unsubscribe = subscribe(() => {
      if (publishTimer.current !== undefined && getConnection().state !== "reading")
        publishReports();
    });
    return () => {
      unsubscribe();
      clearTimeout(publishTimer.current);
      publishTimer.current = undefined;
    };
  }, [publishReports]);
  // A report's filing and scanner are worked out again only when the report, its filing
  // decision or the settings change, so adding one PDF does not redo the whole library.
  const projections = useRef<{
    config: UnitConfig;
    views: WeakMap<Report, { type: ReportType | undefined; view: Report }>;
  }>(undefined);
  const projectReports = useCallback(
    (reports: Report[], filings: Filings, config: UnitConfig): Report[] => {
      if (projections.current?.config !== config)
        projections.current = { config, views: new WeakMap() };
      const { views } = projections.current;
      return reports.map((report) => {
        const type = Object.hasOwn(filings, report.id) ? filings[report.id] : undefined;
        const known = views.get(report);
        if (known && known.type === type) return known.view;
        const filed = filedReport(report, filings);
        const view = { ...filed, identity: effectiveIdentity(filed, config) };
        views.set(report, { type, view });
        return view;
      });
    },
    [],
  );
  const currentReports = useCallback(
    () => projectReports(reportsRef.current, currentOverrides.current, configRef.current),
    [projectReports],
  );
  const [catalogLoaded, setCatalogLoaded] = useState(false);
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
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [compact, setCompact] = useState(false);
  const [loaded, setLoaded] = useState(false);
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

  const bootActive = useRef(false);
  useEffect(() => {
    let active = true;
    bootActive.current = true;
    pauseImports();
    bootPromise.current ??= withQaWriteAdmission(async (admission) => {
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
              sync: "launch",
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
      // Persist IDs once, before settings edits, catalog refresh or source scans.
      await persistSettings(
        io,
        current,
        undefined,
        { local, native: native ?? null },
        undefined,
        admission,
      );
      if (bootActive.current) {
        installConfig(current);
        configInstalled.current = true;
        setOverrides(filings);
        installHistory(savedHistory);
        nextBatchId.current = Math.max(0, ...savedHistory.map((h) => h.batchId ?? 0));
        setLocalReports(savedReports);
        setCatalogLoaded(true);
        setLoaded(true);
        setSettingsReady(true);
        window.dispatchEvent(new Event("ctqa:settings"));
      }
      return { config: current, filings, reports: savedReports };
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
  }, [setOverrides, requireReload, installConfig, setLocalReports, installHistory]);
  useEffect(() => {
    const t = localStorage.getItem("qa-theme");
    if (t === "dark" || t === "light") setTheme(t);
    else if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) setTheme("dark");
    setCompact(localStorage.getItem("qa-compact") === "1");
  }, []);
  useEffect(() => {
    const updateDay = () => setClockDay(localDate());
    const updateSchedule = () => {
      try {
        const { days, dueDay } = normalizeConfig(
          JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null"),
        );
        setSchedule({ days, dueDay });
      } catch {
        setSchedule(DEFAULT);
      }
    };
    const checkExternalSettings = () => {
      updateSchedule();
      if (!configInstalled.current) return;
      try {
        const text = localStorage.getItem(SETTINGS_KEY);
        if (!text || settingsBaseToken(JSON.parse(text)) !== settingsBaseToken(configRef.current))
          requireReload();
      } catch {
        requireReload();
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === SETTINGS_KEY || event.key === null) checkExternalSettings();
    };
    updateDay();
    updateSchedule();
    const clock = window.setInterval(updateDay, 30_000);
    window.addEventListener("focus", updateDay);
    window.addEventListener("ctqa:settings", checkExternalSettings);
    window.addEventListener("storage", storage);
    return () => {
      window.clearInterval(clock);
      window.removeEventListener("focus", updateDay);
      window.removeEventListener("ctqa:settings", checkExternalSettings);
      window.removeEventListener("storage", storage);
    };
  }, [requireReload]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("compact", compact);
  }, [theme, compact]);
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
    if (
      settingsReady &&
      catalogLoaded &&
      loaded &&
      !startupError &&
      !filingErrorRef.current &&
      !reloadRequired
    )
      resumeImports(config);
    else pauseImports();
  }, [settingsReady, catalogLoaded, loaded, startupError, filingError, reloadRequired, config]);
  const [filingBusy, setFilingBusy] = useState(false);
  const writingArchive = useRef(false);
  const file = useCallback(
    async (id: string, type: ReportType) => {
      if (qaCommitInProgress()) return false;
      return withQaWriteAdmission(async (admission) => {
        const report = currentReports().find((r) => r.id === id);
        if (
          !report ||
          configRef.current !== config ||
          !settingsReady ||
          !loaded ||
          !catalogLoaded ||
          startupError ||
          writingArchive.current ||
          settingsWriting.current
        )
          return false;
        const before = currentOverrides.current;
        const previous = Object.hasOwn(before, id) ? before[id] : undefined;
        if (
          !(await writeFilings({ ...before, [id]: type }, admission, [
            { id, type, previous, at: Date.now() },
            ...currentHistory.current,
          ]))
        )
          return false;
        qaCommit(admission, () => {
          log("info", "filing", `${report.fileName} filed as ${type}`);
        });
        return true;
      });
    },
    [
      currentReports,
      config,
      settingsReady,
      loaded,
      catalogLoaded,
      startupError,
      writeFilings,
      installHistory,
    ],
  );

  const nextBatchId = useRef(0);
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
          configRef.current !== config ||
          !settingsReady ||
          !loaded ||
          !catalogLoaded ||
          startupError ||
          settingsWriting.current ||
          writingArchive.current ||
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
    [
      config,
      settingsReady,
      loaded,
      catalogLoaded,
      startupError,
      writeFilings,
      installHistory,
      currentReports,
    ],
  );

  const startupFilingStarted = useRef(false);
  useEffect(() => {
    if (
      !settingsReady ||
      startupError ||
      !loaded ||
      !catalogLoaded ||
      filingBusy ||
      startupFilingStarted.current
    )
      return;
    startupFilingStarted.current = true;
    const organize = async () =>
      withQaWriteAdmission(async () => {
        const candidates = currentReports().filter((report) =>
          needsParserRefresh(report, Boolean(Object.hasOwn(currentOverrides.current, report.id))),
        );
        if (!desktop() || !candidates.length || window.ctqaPortableEnabled) return;
        const scan = startScan("saved-catalog");
        writingArchive.current = true;
        setFilingBusy(true);
        let organized = 0;
        let readingsRecovered = 0;
        let errors = 0;
        try {
          const { recoverArchivedReport } = await import("./qa-pdf");
          for (const report of candidates) {
            const start = performance.now();
            try {
              const { updated, bytes } = await recoverArchivedReport(report);
              const current = currentReports().find(({ id }) => id === report.id);
              if (
                !current ||
                current.originalUrl !== report.originalUrl ||
                !needsParserRefresh(
                  current,
                  Boolean(Object.hasOwn(currentOverrides.current, report.id)),
                )
              )
                continue;
              const filed = filedReport(updated, currentOverrides.current);
              // Persist the parser revision even if the file stays where it was.
              const { saved } = await saveArchivedReport(
                filed,
                new Uint8Array(bytes),
                updated,
                undefined,
                true,
              );
              setLocalReports((all) =>
                all.map((item) =>
                  item.id === report.id && item.originalUrl === report.originalUrl ? updated : item,
                ),
              );
              scan.recordRead({
                report: filed,
                cached: false,
                readMs: Math.round(performance.now() - start),
                saved,
              });
              if (filed.autoFiled && (!current.autoFiled || filed.type !== current.type))
                organized++;
              readingsRecovered += Math.max(
                0,
                filed.measurements.length - report.measurements.length,
              );
            } catch (error) {
              scan.recordFailure(error);
              errors++;
              log("warning", "filing", `Could not reread saved PDF ${report.fileName}`);
            }
          }
          log(
            errors ? "warning" : "info",
            "filing",
            `Saved catalog check: ${candidates.length} checked, ${organized} organized, ${readingsRecovered} readings recovered, ${errors} errors`,
          );
        } finally {
          scan.finish(candidates.length);
          writingArchive.current = false;
          setFilingBusy(false);
        }
      });
    void organize()
      .catch(() => log("error", "filing", "Could not start automatic catalog filing"))
      .finally(() => setCatalogReadyForScan(true));
  }, [
    settingsReady,
    startupError,
    catalogLoaded,
    loaded,
    filingBusy,
    currentReports,
    setLocalReports,
    setCatalogReadyForScan,
  ]);

  const undo = useCallback(
    async (expectedBatchId?: number) => {
      if (qaCommitInProgress()) return;
      return withQaWriteAdmission(async (admission) => {
        const last = currentHistory.current[0];
        if (
          !last ||
          configRef.current !== config ||
          !settingsReady ||
          !loaded ||
          !catalogLoaded ||
          startupError ||
          settingsWriting.current ||
          writingArchive.current ||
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
    [config, settingsReady, loaded, catalogLoaded, startupError, writeFilings, installHistory],
  );

  const classifyReport = useCallback(
    (report: Report) => filedReport(report, currentOverrides.current),
    [],
  );
  const addReport = useCallback(
    (report: Report) => {
      const filed = classifyReport(report);
      const action = filed.needsReview
        ? `sent to Review: ${reviewReason(filed) ?? "needs a look"}`
        : `${filed.autoFiled ? "auto-filed" : "filed"} as ${filed.type}`;
      log(filed.needsReview ? "warning" : "info", "filing", `${report.fileName} ${action}`);
      setLocalReports((reports) =>
        [...reports.filter((r) => r.id !== report.id), report].sort(newestFirst),
      );
      return filed;
    },
    [classifyReport, setLocalReports],
  );

  const saveConfig = async (
    input: Config,
    filings?: Filings,
    expectedBase?: string,
    setupPlan?: SettingsSetupPlan,
    admission?: QaWriteAdmission,
  ): Promise<UnitConfig> => {
    if (!admission) {
      if (qaCommitInProgress()) throw new Error("WRITE_REENTRANT");
      const requestedBase = expectedBase ?? settingsBaseToken(configRef.current);
      return withQaWriteAdmission((token) =>
        saveConfig(input, filings, requestedBase, setupPlan, token),
      );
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
    const reconciled = reconcileConfig(configRef.current, input, reportsRef.current);
    // Native setup snapshots keep the same credential-free wire/local target.
    const next = window.ctqaPortableEnabled && setupPlan ? portableConfig(reconciled) : reconciled;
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
      await persistSettings(
        persistenceIO(admission),
        next,
        filings,
        { base },
        setupPlan,
        admission,
      );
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
              inboxLoaded.current &&
              !inboxErrorRef.current &&
              !settingsWriting.current &&
              !writingArchive.current &&
              !filingErrorRef.current &&
              !reloadRequiredRef.current,
            generation: generation.current,
            config: configRef.current,
            reports: reportsRef.current,
            failures: failuresRef.current,
            reviewed: [...reviewedIds.current],
            filings: currentOverrides.current,
            history: currentHistory.current.map((h) => ({
              id: h.id,
              type: h.type,
              at: h.at,
              ...(h.previous === undefined ? {} : { previous: h.previous }),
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
          undefined,
          admission,
        );
      });
    },
    today: clockDay,
    schedule,
    reports,
    latestReports: currentReports,
    classifyReport,
    addReport,
    pending,
    failedImports,
    addFailedImport,
    keepSourceIssues,
    refreshStoredFailures,
    markFailedImportReviewed,
    file,
    catalogReadyForScan:
      catalogReadyForScan && settingsReady && !startupError && !filingError && !reloadRequired,
    fileMatching,
    undo,
    filingBusy,
    history,
    lastFiling: history[0],
    theme,
    compact,
    overrides,
    restoreFilings: async (f) => {
      if (qaCommitInProgress()) return false;
      return withQaWriteAdmission(async (admission) => {
        if (
          configRef.current !== config ||
          !settingsReady ||
          !loaded ||
          !catalogLoaded ||
          startupError ||
          settingsWriting.current ||
          writingArchive.current
        )
          return false;
        if (!(await writeFilings(f, admission, []))) return false;
        qaCommit(admission, () => {
          log("info", "settings", `Filing decisions restored: ${Object.keys(f).length}`);
        });
        return true;
      });
    },
    toggleTheme: () =>
      setTheme((t) => {
        const n = t === "dark" ? "light" : "dark";
        localStorage.setItem("qa-theme", n);
        return n;
      }),
    toggleCompact: () =>
      setCompact((c) => {
        localStorage.setItem("qa-compact", c ? "0" : "1");
        return !c;
      }),
  };
  const recoveryCount = failedImports.filter((entry) => entry.recovery).length;
  return (
    <Ctx.Provider value={value}>
      {reloadRequired && (
        <div role="alert" className="m-4 rounded border border-destructive p-4">
          Settings registry is stale. Reload the app before saving or scanning. Pending edits remain
          only in this view; reloading discards unsaved edits.
        </div>
      )}
      {startupError && (
        <div role="alert" className="m-4 rounded border border-destructive p-4">
          Settings recovery required: {startupError}. Source scans are paused; no mixed-state
          success was recorded.
        </div>
      )}
      {filingError && (
        <div role="alert" className="m-4 rounded border border-destructive p-4">
          {filingError}
        </div>
      )}
      {inboxError && (
        <div role="alert">
          Review Inbox recovery status could not be loaded. An empty queue is not confirmed.
        </div>
      )}
      {recoveryCount > 0 && (
        <div role="alert">
          {recoveryCount} Inbox recovery {recoveryCount === 1 ? "issue remains" : "issues remain"}.
          View Import issues with all units selected. Retained artifacts have not been repaired.
        </div>
      )}
      {children}
    </Ctx.Provider>
  );
}

export function useQa() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useQa outside QaProvider");
  return v;
}
