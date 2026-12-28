import {
  refreshTotals,
  finishRefresh,
  type RefreshRow,
  type RefreshTotals,
} from "@/lib/qa-refresh-summary";
import { publishSchedule } from "@/lib/qa-refresh-clock";
import {
  folderRetryEvent,
  scannerRefreshEvent,
  connectionReason,
  reconnectEvent,
} from "./settings/connection";
import { createFolderRetries } from "@/lib/qa-folder-retries";
import {
  pendingIdentification,
  skippedIdentification,
  WrongScannerError,
  usePdfIdentification,
} from "./usePdfIdentification";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { importsReady } from "@/lib/qa-import-gate";
import { bindingIsCurrent, type ImportBinding } from "@/lib/qa-identity";
import type { Source } from "@/lib/qa-settings";
import { RepeatedEmptyPdf, placeSavedReport } from "@/lib/qa-pdf";
import { PdfReadError, pdfReadErrorCode } from "@/lib/qa-read-error";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktop,
  type DesktopBridge,
  type FolderIssue,
  type FolderPreparation,
} from "@/lib/qa-desktop";
import {
  hasFolderPath,
  normalizeConfig,
  parseSettingsJson,
  SETTINGS_KEY,
  kindOf,
} from "@/lib/qa-settings";
import { toast } from "sonner";
import { useQa } from "@/lib/qa-store";
import { completedHere } from "@/lib/qa-activity";
import { startScan, type ScanTrigger } from "@/lib/qa-scan-log";
import { log, markFolderOpened, recordFolderCheck, setConnection } from "@/lib/qa-logger";
import { finishStartupCheck } from "@/lib/qa-startup-check";

type SourcePdf = File & { sourceKey?: string; relativePath?: string; savedReportId?: string };

type ImportBatch = {
  files: SourcePdf[];
  unreadableFiles: string[];
  issues?: FolderIssue[];
  unchanged: number;
  readMs: number;
};

async function* desktopBatches(bridge: DesktopBridge, id: string): AsyncGenerator<ImportBatch> {
  let done = false;
  while (!done) {
    const start = performance.now();
    const batch = await bridge.nextFolderBatch(id);
    done = batch.done;
    // Reports saved earlier come first: they never ask a question, and a question about a new PDF
    // would end this batch before they are read.
    const files = [...batch.files].sort(
      (a, b) => Number(Boolean(b.savedReportId)) - Number(Boolean(a.savedReportId)),
    );
    yield {
      files: files.map(({ name, data, sourceKey, relativePath, savedReportId }) =>
        Object.assign(
          new File([data as BlobPart], name, { type: "application/pdf" }),
          sourceKey ? { sourceKey } : {},
          relativePath ? { relativePath } : {},
          savedReportId ? { savedReportId } : {},
        ),
      ),
      unreadableFiles: batch.unreadableFiles,
      ...(batch.issues ? { issues: batch.issues } : {}),
      unchanged: batch.unchanged,
      readMs: Math.round(performance.now() - start),
    };
  }
}

type DirHandle = {
  kind: "directory";
  name: string;
  values(): AsyncIterable<DirHandle | FileHandle>;
  getDirectoryHandle(n: string, o?: { create: boolean }): Promise<DirHandle>;
  getFileHandle(n: string, o?: { create: boolean }): Promise<FileHandle>;
  isSameEntry?(other: DirHandle): Promise<boolean>;
};
type FileHandle = {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(d: Blob): Promise<void>; close(): Promise<void> }>;
};
type Picker = (o?: { mode?: "read" | "readwrite"; startIn?: "desktop" }) => Promise<DirHandle>;

/** The browser's own folder picker, when it has one (Chrome / Edge on Windows). */
export const picker = () =>
  (globalThis as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker;

const browserFolders = new Map<string, { unitId: string; revision: number; handle: DirHandle }>();
async function* walk(dir: DirHandle, prefix = ""): AsyncGenerator<SourcePdf> {
  for await (const h of dir.values()) {
    if (h.kind === "directory") yield* walk(h, prefix + h.name + "/");
    else if (h.name.toLowerCase().endsWith(".pdf"))
      yield Object.assign(await h.getFile(), { relativePath: prefix + h.name });
  }
}

/**
 * Opens a folder (or a hand-picked set of PDFs) and files every report it finds.
 * Shared by the top-bar button and the Folders page so both behave identically.
 * Everything stays in this browser tab: the PDFs are never uploaded anywhere.
 */
export function useFolderReader(onDone?: () => void, autoConnect = false) {
  const {
    addFailedImport,
    addReport,
    classifyReport,
    latestReports,
    storedReport,
    keepSourceIssues,
    refreshStoredFailures,
    catalogReadyForScan,
    config,
    settingsReady,
  } = useQa();
  const [rescan, setRescan] = useState(false);
  // Keep each folder's reason while another scan is running. A scheduled tick
  // must not downgrade an explicit Retry or unpause a different account.
  const fullRescan = useRef<ScanTrigger | undefined>(undefined);
  const pendingFolders = useRef(new Map<string, ScanTrigger>());
  const scanning = useRef(false);
  const enqueue = useCallback((trigger: ScanTrigger, id?: string) => {
    if (id) {
      if (trigger === "manual" || pendingFolders.current.get(id) !== "manual")
        pendingFolders.current.set(id, trigger);
    } else if (fullRescan.current !== "manual") fullRescan.current = trigger;
    if (!scanning.current) setRescan(true);
  }, []);
  const identification = usePdfIdentification(autoConnect ? () => enqueue("manual") : undefined);
  const [sourceChoice, setSourceChoice] = useState("");
  const bindingFor = (s?: Source): ImportBinding =>
    s?.id ? { sourceId: s.id, unitId: s.unitId!, bindingRevision: s.bindingRevision! } : {};
  const currentBinding = (binding: ImportBinding) => {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? bindingIsCurrent(normalizeConfig(JSON.parse(raw)), binding) : false;
  };
  const [busy, setBusy] = useState<string | null>(null);
  const initialConnection = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  async function readFiles(
    batches: AsyncIterable<ImportBatch> | ImportBatch[],
    folder: string,
    total: number,
    kind: "local" | "network" = "local",
    sourceReadMs = 0,
    configuredFolder?: number,
    source?: Source,
    beforeDecision?: () => Promise<void>,
    session?: { totals: RefreshTotals; known: Set<string>; trigger: ScanTrigger },
  ) {
    const binding = bindingFor(source);
    let imported = false;
    const scan = startScan(kind, sourceReadMs, configuredFolder, 0, session?.trigger, source);
    let ok = 0,
      bad = 0,
      skipped = 0,
      repeatedEmpty = 0,
      unidentified = 0,
      saved = 0,
      unsaved = 0,
      unchanged = 0,
      placed = 0;
    const issueIds = new Set<string>(),
      issuePaths: string[] = [];
    const progress = () =>
      setConnection({ done: ok + bad + skipped + unidentified + unchanged, failed: bad });
    log("info", "folder", `Opened folder "${folder}" (${kind}): ${total} PDFs found`);
    setConnection({
      state: "reading",
      scannerName: source?.name ?? folder,
      kind,
      folder,
      done: 0,
      total,
      failed: 0,
      at: new Date().toISOString(),
    });
    try {
      for await (const batch of batches) {
        if (!importsReady(binding))
          throw new Error("Source scan discarded during settings recovery");
        scan.recordSourceBatch(batch.readMs, batch.unchanged);
        unchanged += batch.unchanged;
        if (session) session.totals.unchanged += batch.unchanged;
        const issues: FolderIssue[] =
          batch.issues ??
          batch.unreadableFiles.map((name) => ({
            name,
            relativePath: name,
            code: "pdf-read-failed" as const,
          }));
        for (const issue of issues) {
          const id =
            issue.code === "pdf-read-failed"
              ? JSON.stringify([
                  binding.sourceId ?? binding.unitId ?? null,
                  binding.bindingRevision ?? null,
                  issue.name,
                ])
              : JSON.stringify([
                  binding.sourceId ?? binding.unitId ?? null,
                  binding.bindingRevision ?? null,
                  issue.relativePath,
                  issue.code,
                ]);
          issueIds.add(id);
          issuePaths.push(issue.relativePath);
          addFailedImport({
            id,
            binding: { ...binding, relativePath: issue.relativePath },
            fileName: issue.name,
            code: issue.code,
            ...(issue.reason ? { reason: issue.reason } : {}),
            at: new Date().toISOString(),
            archived: false,
          });
          scan.recordFailure(
            issue.code === "pdf-read-failed"
              ? new Error("PDF source could not be read")
              : new PdfReadError(issue.code, "Source file verification failed"),
          );
          log(
            "error",
            "file",
            `Source issue for ${issue.relativePath}: ${issue.code}${issue.reason ? ` (${issue.reason})` : ""}`,
          );
          bad++;
        }
        progress();
        for (const file of batch.files) {
          setBusy(`Reading ${file.name}…`);
          try {
            if (!currentBinding(binding))
              throw new Error("Source binding changed; batch discarded");
            if (file.savedReportId && file.sourceKey) {
              // Already in the library, so a PDF that cannot be placed is no import issue.
              const done = await placeSavedReport(
                file,
                file.savedReportId,
                {
                  classifyReport,
                  addReport,
                  addFailedImport,
                  reports: latestReports,
                  storedReport,
                },
                file.sourceKey,
                { ...binding, ...(file.relativePath ? { relativePath: file.relativePath } : {}) },
              ).catch(() => false);
              if (done) placed++;
              else
                log(
                  "info",
                  "folder",
                  `${file.name}: saved earlier, but not clearly from ${source?.name ?? "this folder's scanner"}, so it stays unassigned`,
                );
              unchanged++;
              if (session) session.totals.unchanged++;
              scan.recordSourceBatch(0, 1);
              progress();
              continue;
            }
            const result = await identification.read(
              file,
              file.sourceKey,
              { ...binding, ...(file.relativePath ? { relativePath: file.relativePath } : {}) },
              {
                background: Boolean(beforeDecision),
                ...(beforeDecision ? { beforeDecision } : {}),
              },
            );
            if (result === skippedIdentification) {
              unidentified++;
              progress();
              continue;
            }
            if (result === pendingIdentification || result === null) {
              scan.finish(total, {
                code: result === pendingIdentification ? "identity-pending" : "identity-cancelled",
              });
              toast.warning(
                result === pendingIdentification
                  ? "A PDF prints a scanner the program does not know. Choose its scanner to continue reading."
                  : "Identification cancelled. Remaining files were not read.",
              );
              return true;
            }
            if (session) {
              if (session.known.has(result.report.id)) session.totals.reused++;
              else {
                session.known.add(result.report.id);
                session.totals.added++;
                if (result.saved && !result.archiveError) imported = true;
              }
            }
            scan.recordRead(result);
            ok++;
            if (result.saved) saved++;
            if (result.archiveError) unsaved++;
          } catch (error) {
            if (error instanceof WrongScannerError) {
              const relativePath = file.relativePath ?? file.name,
                id = JSON.stringify([
                  binding.sourceId ?? binding.unitId ?? null,
                  binding.bindingRevision ?? null,
                  relativePath,
                  error.code,
                  error.digest,
                ]);
              issueIds.add(id);
              addFailedImport({
                id,
                binding: { ...binding, relativePath },
                fileName: file.name,
                code: error.code,
                reason: `printed-${error.printed}`,
                at: new Date().toISOString(),
                archived: false,
              });
              log("error", "file", `${relativePath}: printed by ${error.printed}, not read`);
            }
            scan.recordFailure(error);
            if (error instanceof RepeatedEmptyPdf) repeatedEmpty++;
            if (pdfReadErrorCode(error) === "empty-pdf") skipped++;
            else bad++;
          }
          progress();
        }
      }
    } catch (error) {
      scan.finish(total, { code: "folder-batch-failed" });
      throw error;
    } finally {
      if (imported && source?.id && currentBinding(binding)) completedHere(source, true);
      if (session) session.totals.issues += bad + skipped - repeatedEmpty + unidentified + unsaved;
      setConnection({ state: "ready" });
      setBusy(null);
    }
    const summary = scan.finish(total);
    // Only a configured native scan checks every file in the folder.
    if (beforeDecision && source?.id) keepSourceIssues(source.id, issueIds, issuePaths);
    if (
      source?.id &&
      beforeDecision &&
      !bad &&
      !skipped &&
      !unsaved &&
      !unidentified &&
      total > 0 &&
      ok + unchanged === total &&
      currentBinding(binding)
    )
      completedHere(source);
    if (currentBinding(binding)) markFolderOpened(folder, kind, ok + unchanged, source);
    log(
      bad || unsaved || unidentified ? "warning" : "success",
      "folder",
      `Finished "${folder}": ${ok} read, ${unchanged} unchanged, ${bad} failed, ${skipped} empty, ${unidentified} without a chosen scanner, ${summary.queuedForReview} ${summary.queuedForReview === 1 ? "report" : "reports"} for review, ${summary.duplicateReads ?? 0} ${summary.duplicateReads === 1 ? "duplicate" : "duplicates"}, ${summary.cached} cached, ${saved} saved, ${unsaved} archive failures, ${summary.durationMs} ms total`,
    );
    if (placed)
      log(
        "info",
        "folder",
        `${placed} reports saved earlier are now connected to ${source?.name ?? "their scanner"}`,
      );
    const message = `${ok} reports read${placed ? ` · ${placed} earlier reports connected to this scanner` : ""}${desktop() ? ` · ${saved} new PDFs saved to QA Library` : ""}${bad ? ` · ${bad} source issues require attention` : ""}${skipped ? ` · ${skipped} empty skipped` : ""}${unidentified ? ` · ${unidentified} not read: scanner not chosen` : ""}${unsaved ? ` · ${unsaved} copies could not be saved` : ""}`;
    if (bad || unsaved || unidentified) toast.warning(message);
    else if (ok || (!unchanged && !repeatedEmpty)) toast.success(message);
    onDone?.();
    return false;
  }

  function readSelectedFiles(files: File[], folder: string, source?: Source) {
    return readFiles(
      [{ files, unreadableFiles: [], unchanged: 0, readMs: 0 }],
      folder,
      files.length,
      "local",
      0,
      undefined,
      source,
    );
  }

  /** Desktop program only: connect every configured scanner folder with its saved login. */
  const retries = useRef<ReturnType<typeof createFolderRetries> | null>(null);
  if (!retries.current) retries.current = createFolderRetries((id) => enqueue("recovery", id));
  useEffect(() => {
    retries.current!.reconcile(config.sources);
  }, [config.sources]);
  useEffect(() => () => retries.current!.dispose(), []);
  useEffect(() => {
    if (!autoConnect) return;
    return desktop()?.onLocalChange?.((id, revision, available) => {
      const saved = localStorage.getItem(SETTINGS_KEY);
      if (!saved) return;
      let cfg;
      try {
        cfg = normalizeConfig(JSON.parse(saved));
      } catch {
        return;
      }
      const source = cfg.sources.find((s) => s.id === id);
      if (
        cfg.sync === "launch" ||
        !source ||
        source.bindingRevision !== revision ||
        kindOf(source) !== "local" ||
        source.enabled === false
      )
        return;
      if (!available) {
        log("warning", "folder", "Local change detection unavailable. Scheduled checks continue.");
        return;
      }
      enqueue("file-change", id);
    });
  }, [autoConnect, enqueue]);
  async function connectAll(
    targets?: Set<string>,
    batchTrigger: ScanTrigger = "manual",
    perFolder = new Map<string, ScanTrigger>(),
  ) {
    const d = desktop();
    if (!d || !catalogReadyForScan || !settingsReady) return;
    if (identification.hasPending()) return;
    if (scanning.current) {
      if (!targets) enqueue(batchTrigger);
      else for (const id of targets) enqueue(perFolder.get(id) ?? batchTrigger, id);
      if (!targets) for (const [id, reason] of perFolder) enqueue(reason, id);
      return;
    }
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (!saved) return;
    let cfg;
    try {
      cfg = normalizeConfig(JSON.parse(saved) as unknown);
    } catch {
      return;
    }
    const overall = refreshTotals();
    const rows = new Map<string, RefreshRow>();
    const known = new Set((latestReports?.() ?? []).map((r) => r.id));
    scanning.current = true;
    try {
      const ordered = Array.from(cfg.sources.entries()).filter(
        ([, s]) =>
          (!targets || targets.has(s.id!)) &&
          s.enabled !== false &&
          hasFolderPath(s) &&
          !cfg.units.some((unit) => unit.id === s.unitId && unit.retired),
      );
      const reasonFor = (s: Source) =>
        batchTrigger === "manual" && !targets ? "manual" : (perFolder.get(s.id!) ?? batchTrigger);
      const paused = (s: Source) =>
        ["scheduled", "recovery"].includes(reasonFor(s)) && retries.current!.blocked(s);
      const prepared = new Map<string, { result: FolderPreparation; ms: number }>();
      // The first scan (even a USB scan) checks other folders for aliases.
      // Give saved accounts first use of Windows before any folder probe.
      if (ordered.length > 1 && d.prepareNetworkFolder) {
        const accountsFirst = [...ordered].sort(
          ([, a], [, b]) => Number(!!b.user?.trim()) - Number(!!a.user?.trim()),
        );
        for (const [, s] of accountsFirst) {
          if (localStorage.getItem(SETTINGS_KEY) !== saved) break;
          if (
            kindOf(s) !== "network" ||
            paused(s) ||
            (!s.user?.trim() &&
              (reasonFor(s) === "scheduled" || !/^[a-z]:[\\/]/i.test(s.path.trim())))
          )
            continue;
          setBusy("Connecting " + s.name + "…");
          const start = performance.now();
          const result = await d.prepareNetworkFolder({ ...s, kind: "network" }).catch(() => ({
            ok: false as const,
            error: "Could not verify network folder settings.",
            diagnostic: { code: "source-unsafe" },
          }));
          prepared.set(s.id!, { result, ms: performance.now() - start });
        }
      }
      if (batchTrigger === "startup")
        ordered.sort(
          ([, a], [, b]) => Number(kindOf(a) === "network") - Number(kindOf(b) === "network"),
        );
      for (const [index, s] of ordered) {
        if (localStorage.getItem(SETTINGS_KEY) !== saved) {
          overall.partial = true;
          break;
        }
        const unit = cfg.units.find((u) => u.id === s.unitId);
        const key = unit?.id ?? s.id!;
        const totals = rows.get(key) ?? {
          ...refreshTotals(),
          name: unit ? unitDisplayName(unit, cfg.units) : s.name,
          reasons: new Set<string>(),
        };
        rows.set(key, totals);
        const trigger = reasonFor(s);
        if (paused(s)) {
          totals.partial = true;
          totals.issues++;
          totals.reasons.add(
            "Automatic checks paused for this folder. Verify access in Settings, then retry.",
          );
          continue;
        }
        setBusy(`Connecting ${s.name}…`);
        totals.folders++;
        const connectionStart = performance.now();
        const kind = kindOf(s);
        try {
          const prior = prepared.get(s.id!);
          const restoreDrive =
            !prior && kind === "network" && ["startup", "manual", "recovery"].includes(trigger);
          const res =
            prior && !prior.result.ok
              ? prior.result
              : await d.startFolderScan({ ...s, kind }, restoreDrive);
          if (localStorage.getItem(SETTINGS_KEY) !== saved) {
            totals.partial = true;
            if (res.ok) await d.endFolderScan(res.id);
            break;
          }
          recordFolderCheck(s, res.ok, res.ok ? undefined : res.diagnostic);
          if (res.ok) {
            if (res.driveRestored || (prior?.result.ok && prior.result.driveRestored))
              log(
                "success",
                "folder",
                `Folder ${index + 1} · Windows drive reconnected. Checking PDFs now.`,
              );
            else if (retries.current!.pending(s.id!))
              log("success", "folder", `Folder ${index + 1} reconnected. Checking PDFs now.`);
            retries.current!.recover(s.id!);
          }
          const sourceReadMs = Math.round(performance.now() - connectionStart + (prior?.ms ?? 0));
          if (res.ok && cfg.units.find((u) => u.id === s.unitId)?.provisional) {
            totals.issues++;
            totals.reasons.add("Confirm the scanner model in Settings.");
            // Nothing from this folder can be filed yet, so say it once instead of once per PDF.
            await d.endFolderScan(res.id);
            startScan(kind, sourceReadMs, index + 1, 0, trigger, s).finish(0, {
              code: "scanner-unconfirmed",
            });
            const message = `Confirm the model of ${s.name} in Settings. Its ${res.total} PDFs were not read.`;
            log("warning", "folder", message);
            toast.warning(message, { id: `unconfirmed-${s.id}` });
            continue;
          }
          if (!res.ok) {
            totals.issues++;
            const issue = res.diagnostic;
            totals.reasons.add(connectionReason(issue));
            const repeated = retries.current!.pending(s.id!);
            retries.current!.fail(s, issue.code);
            if (kind === "network" && retries.current!.pending(s.id!)) {
              totals.reasons.add("This folder will retry automatically and scan when available.");
            }
            startScan(kind, sourceReadMs, index + 1, 0, trigger, s).finish(0, issue);
            log(
              "error",
              "folder",
              `${res.error} (${issue.code}${issue.nativeCode === undefined ? "" : `, code ${issue.nativeCode}`})`,
            );
            if (!repeated || trigger === "manual" || !retries.current!.pending(s.id!)) {
              if (issue.code === "network-login-failed")
                toast.error(connectionReason(issue), { id: "folder-login-" + issue.nativeCode });
              else toast.error(connectionReason(issue));
            }
            continue;
          }
          let ended = false;
          const end = async () => {
            if (!ended) {
              await d.endFolderScan(res.id);
              ended = true;
            }
          };
          try {
            const folder = s.path.trim().split(/[\\/]/).filter(Boolean).pop() ?? s.name;
            const stopped = await readFiles(
              desktopBatches(d, res.id),
              folder,
              res.total,
              kind,
              sourceReadMs,
              index + 1,
              s,
              end,
              { totals, known, trigger },
            );
            if (stopped) {
              totals.partial = true;
              break;
            }
          } finally {
            await end();
          }
        } catch {
          totals.issues++;
          totals.partial = true;
          if (localStorage.getItem(SETTINGS_KEY) === saved) recordFolderCheck(s, false);
          totals.reasons.add(
            s.portableFolderId
              ? "Reconnect the drive and check the PDF folder in Settings."
              : "Scan interrupted. Check folder access in Settings.",
          );
          const message = s.portableFolderId
            ? `Scan interrupted for ${s.name}. Check the drive connection, then select the PDF folder again in Settings.`
            : `Scan interrupted for ${s.name}. Check folder access in Settings, then use Folders → Refresh now.`;
          log("error", "folder", message);
          toast.error(message);
        }
      }
      if (!targets)
        await refreshStoredFailures().catch(() => {
          overall.issues++;
          log("warning", "folder", "Could not check the stored unreadable PDFs again");
        });
    } finally {
      scanning.current = false;
      finishRefresh(overall, Boolean(targets), [...rows.values()]);
      setBusy(null);
      if (fullRescan.current || pendingFolders.current.size) setRescan(true);
    }
  }
  useEffect(() => {
    if (!autoConnect || !catalogReadyForScan || !settingsReady) return;
    let active = true;
    const loadSettings = async () => {
      if (!active || initialConnection.current) return;
      initialConnection.current = true;
      try {
        await connectAll(undefined, "startup");
      } finally {
        finishStartupCheck();
      }
    };
    let timer: number | undefined;
    const schedule = () => {
      window.clearInterval(timer);
      publishSchedule();
      const saved = localStorage.getItem(SETTINGS_KEY);
      if (!saved || !desktop()) return;
      try {
        const { sync } = normalizeConfig(JSON.parse(saved));
        publishSchedule(sync);
        if (sync !== "launch")
          timer = window.setInterval(
            () => {
              publishSchedule(sync);
              enqueue("scheduled");
            },
            Number(sync) * 60_000,
          );
      } catch {
        /* leave a malformed schedule inactive */
      }
    };
    void loadSettings().then(() => {
      if (active) schedule();
    });
    window.addEventListener("ctqa:settings", schedule);
    return () => {
      active = false;
      window.clearInterval(timer);
      publishSchedule();
      window.removeEventListener("ctqa:settings", schedule);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoConnect, catalogReadyForScan, settingsReady]);

  // Saving settings pauses reading for a moment. A request made meanwhile is kept, not lost.
  useEffect(() => {
    if (!autoConnect) return;
    const again = () => enqueue("manual");
    window.addEventListener(reconnectEvent, again);
    const retry = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (
        !id ||
        !config.sources.some((s) => s.id === id && s.enabled !== false && hasFolderPath(s))
      )
        return;
      enqueue("manual", id);
    };
    window.addEventListener(folderRetryEvent, retry);
    const one = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id) return;
      for (const s of config.sources)
        if (s.unitId === id && s.id && s.enabled !== false && hasFolderPath(s))
          enqueue("manual", s.id);
    };
    const online = () => retries.current!.online(config.sources);
    window.addEventListener(scannerRefreshEvent, one);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener(reconnectEvent, again);
      window.removeEventListener(folderRetryEvent, retry);
      window.removeEventListener(scannerRefreshEvent, one);
      window.removeEventListener("online", online);
    };
  }, [autoConnect, config.sources, enqueue]);
  // A requested reading waits until the program may read, and then uses the current settings.
  useEffect(() => {
    if (!rescan || !catalogReadyForScan || !settingsReady) return;
    setRescan(false);
    if (scanning.current) return;
    const perFolder = pendingFolders.current;
    const targets = fullRescan.current ? undefined : new Set(perFolder.keys());
    const trigger = fullRescan.current ?? "manual";
    pendingFolders.current = new Map();
    fullRescan.current = undefined;
    void connectAll(targets, trigger, perFolder).catch((error) => toast.error(String(error)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rescan, catalogReadyForScan, settingsReady]);

  async function openFolder() {
    if (!settingsReady || !catalogReadyForScan) {
      toast.error("Settings recovery is not complete");
      return;
    }
    const source = config.sources.find((s) => s.id === sourceChoice);
    const p = picker();
    if (!p) {
      input.current?.click();
      return;
    }
    try {
      const d = await p({ startIn: "desktop" });
      if (source?.id && source.unitId) {
        for (const entry of browserFolders.values())
          if (
            entry.unitId !== source.unitId &&
            entry.handle.isSameEntry &&
            (await entry.handle.isSameEntry(d))
          )
            throw new Error(
              "This selected folder is already associated with another physical scanner",
            );
        browserFolders.set(source.id, {
          unitId: source.unitId,
          revision: source.bindingRevision!,
          handle: d,
        });
      }
      const files: File[] = [];
      try {
        for await (const file of walk(d)) files.push(file);
      } catch (error) {
        startScan("local").finish(files.length, { code: "folder-enumeration-failed" });
        throw error;
      }
      await readSelectedFiles(files, d.name, source);
    } catch (error) {
      setBusy(null);
      if (error instanceof DOMException && error.name === "AbortError") return;
      log("error", "folder", "Could not open the selected folder");
      toast.error("Could not open the selected folder");
    }
  }

  /** Hidden fallback picker for browsers without a folder picker. Render it once. */
  const sourceUnitName = (s: Source) => {
    const unit = config.units.find((u) => u.id === s.unitId);
    return unit ? unitDisplayName(unit, config.units) : s.name;
  };
  const inputEl = (
    <>
      <details className="text-sm" open={sourceChoice !== ""}>
        <summary className="cursor-pointer text-muted-foreground">
          Scanner for the chosen folder
        </summary>
        <select
          aria-label="Scanner for the chosen folder"
          className="mt-2 h-9 rounded-md border bg-card px-2"
          value={sourceChoice}
          onChange={(e) => setSourceChoice(e.target.value)}
        >
          <option value="">
            Match by the serial number printed in each PDF (PDFs without one stay not matched)
          </option>
          {config.sources.map((s) => (
            <option key={s.id} value={s.id}>
              {sourceUnitName(s)} · {s.path}
            </option>
          ))}
        </select>
      </details>
      <input
        ref={input}
        type="file"
        multiple
        accept="application/pdf"
        className="hidden"
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={(e) => {
          const f = Array.from(e.target.files ?? []).filter((x) =>
            x.name.toLowerCase().endsWith(".pdf"),
          );
          if (f.length)
            void readSelectedFiles(
              f.map((file) => Object.assign(file, { relativePath: file.webkitRelativePath })),
              (f[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split("/")[0] ||
                "Selected folder",
              config.sources.find((s) => s.id === sourceChoice),
            );
          e.target.value = "";
        }}
      />
      {identification.identification}
    </>
  );

  return {
    busy,
    setBusy,
    openFolder,
    inputEl,
    connectAll,
    identification: identification.identification,
  };
}
