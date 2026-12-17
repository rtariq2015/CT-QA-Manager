import { useScannerSetup } from "@/components/qa/useScannerSetup";
import { unitDisplayName } from "@/lib/qa-unit-name";
import {
  addSetupScanner,
  createSetupDraft,
  editSetupDraft,
  editSetupUnit,
  editSetupIdentifier,
  linkSetupFolder,
  refreshSetupDraft,
  type SetupDraft,
} from "@/lib/qa-setup";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Plus, Trash2, Upload } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useQa } from "@/lib/qa-store";
import { holdQaWrites, type QaWriteAdmission } from "@/lib/qa-write-barrier";
import { makeBackup, parseBackup } from "@/lib/qa-backup";
import {
  buildSettingsJson,
  parseSettingsJson,
  hasFolderPath,
  kindOf,
  normalizeConfig,
  folderRows,
  SETTINGS_KEY,
  type Config,
  type UnitConfig,
  type FolderKind,
  type Source,
} from "@/lib/qa-settings";
import { SCANNERS, type ScannerId } from "@/lib/qa-data";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageHeader, Pill } from "@/components/qa/ui";
import { LiveLogView, useConnection } from "@/components/qa/LiveLog";
import {
  exportDiagnostic,
  folderCheck,
  getConnection,
  log,
  recordFolderCheck,
  setConnection,
} from "@/lib/qa-logger";
import { buildUsbPackage } from "@/lib/qa-portable";
import { download as requestDownload } from "@/lib/qa-library";
import { desktop, type LoginStatus, type FolderDiagnostic } from "@/lib/qa-desktop";
import { DriveBackup } from "@/components/qa/DriveBackup";

export const Route = createFileRoute("/settings")({
  head: () => ({
    meta: [
      { title: "Settings — CT QA Manager Companion" },
      {
        name: "description",
        content:
          "Set the scanner folders (local or network), monthly due day and sync schedule for CT QA reports.",
      },
      { property: "og:title", content: "Settings — CT QA Manager Companion" },
      {
        property: "og:description",
        content: "Scanner folders, local or network, and QA schedule.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Settings,
});

const KEY = SETTINGS_KEY;
const KIND_LABEL: Record<FolderKind, string> = { local: "Local / Desktop", network: "Network" };
const KIND_HINT: Record<FolderKind, string> = {
  local: "A folder on this computer — no login needed.",
  network: "A shared folder on the hospital network — needs a login.",
};
const inp = "h-11 w-full rounded-md border bg-card px-3";
const loginKey = (source: Source) =>
  JSON.stringify([source.name, source.path, source.user ?? "", kindOf(source)]);

const passwordKey = (source: Source) => source.id ?? loginKey(source);
const connectionKey = (source: Source) =>
  JSON.stringify([
    source.id,
    source.unitId,
    source.bindingRevision,
    source.path.trim(),
    kindOf(source),
    source.user ?? "",
  ]);
function connectionReason(diagnostic?: FolderDiagnostic) {
  const reasons: Record<string, string> = {
    "network-login-failed": "Windows could not sign in with the saved network login.",
    "network-login-approval": "Approve the existing login or enter a login for this share.",
    "credential-conflict":
      "Windows already has a connection using a different account. No connections were removed.",
    "folder-access-denied": "Access to the folder was denied.",
    "folder-not-found": "The folder or drive could not be found.",
    "folder-unavailable": "The folder could not be opened.",
    "source-unsafe": "The folder identity or containment could not be verified.",
    "folder-limit": "The folder exceeds the supported reading limits.",
  };
  const reason =
    diagnostic && Object.hasOwn(reasons, diagnostic.code)
      ? reasons[diagnostic.code]!
      : "The connection could not be verified.";
  const code = diagnostic?.nativeCode;
  return (
    reason +
    (typeof code === "number" && Number.isSafeInteger(code) && Math.abs(code) <= 2147483647
      ? ` (${code >= 0 ? "Windows error" : "System error"} ${code})`
      : "")
  );
}
function thrownConnectionReason(error: unknown) {
  if (
    error instanceof Error &&
    /^(Source (binding|folder) changed; operation discarded|Settings changed during binding validation|Physical scanner is unavailable)$/.test(
      error.message,
    )
  )
    return "Scanner settings changed; save the current folder binding before connecting again.";
  return "The connection check could not be completed. Settings and Windows access may need checking.";
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Settings() {
  const qa = useQa();
  const conn = useConnection();
  const [draft, setDraft] = useState(() => createSetupDraft(qa.config));
  const draftRef = useRef(draft),
    latestConfig = useRef(qa.config);
  const [saving, setSaving] = useState(false),
    savingRef = useRef(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const installDraft = useCallback((next: SetupDraft) => {
    draftRef.current = next;
    setDraft(next);
  }, []);
  const refreshDraft = useCallback(
    (config: Config) => {
      latestConfig.current = normalizeConfig(config);
      installDraft(refreshSetupDraft(draftRef.current, config));
    },
    [installDraft],
  );
  const cfg = draft.value;
  const [editing, setEditing] = useState<string | null>(null);
  const editorId = cfg.units.some((unit) => unit.id === editing && !unit.retired)
    ? editing
    : cfg.units.find((unit) => !unit.retired)?.id;
  const [outcomes, setOutcomes] = useState<
    Record<string, { binding: string; message: string; failed: boolean }>
  >({});
  const outcome = (source: Source) => {
    const found = outcomes[passwordKey(source)];
    return found?.binding === connectionKey(source) ? found : undefined;
  };
  const showOutcome = (source: Source, message: string, failed = false) =>
    setOutcomes((current) => ({
      ...current,
      [passwordKey(source)]: { binding: connectionKey(source), message, failed },
    }));
  const setup = useScannerSetup({
    existingFoldersOnly: true,
    draft,
    committed: qa.config,
    reports: qa.reports,
    current: () => draftRef.current,
    install: installDraft,
    reserve: () => {
      if (savingRef.current || !qa.settingsReady || qa.reloadRequired) return false;
      savingRef.current = true;
      setSaving(true);
      setDraftError(null);
      return true;
    },
    release: () => {
      savingRef.current = false;
      setSaving(false);
    },
    error: (message) => {
      setDraftError(message);
      toast.error(message);
    },
  });
  const addScanner = () => {
    if (savingRef.current) return;
    const next = addSetupScanner(draftRef.current, "New scanner", "xcite", "", "local");
    installDraft(next);
    setEditing(next.value.units.at(-1)!.id);
  };
  const addFolder = (unitId: string) => {
    if (savingRef.current) return;
    try {
      installDraft(linkSetupFolder(draftRef.current, unitId, "", "local"));
    } catch (error) {
      toast.error(String(error));
    }
  };
  const [pw, setPw] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, LoginStatus>>({});
  const [loginRevision, setLoginRevision] = useState(0);
  const [isDesktop, setIsDesktop] = useState(false);
  const [testing, setTesting] = useState<number>();
  const [usbBusy, setUsbBusy] = useState(false);
  const exportUsb = async () => {
    setUsbBusy(true);
    try {
      const zip = await buildUsbPackage(cfg, window.location.origin);
      requestDownload("CTQA-USB.zip", zip as BlobPart, "application/zip");
      log(
        "info",
        "settings",
        "USB folders/settings package prepared; download requested, delivery not confirmed. No PDFs included.",
      );
    } catch {
      toast.error("Could not prepare the USB package; delivery was not confirmed.");
    } finally {
      setUsbBusy(false);
    }
  };
  useEffect(() => {
    const d = desktop();
    setIsDesktop(Boolean(d));
    if (!d) return;
    let active = true;
    void Promise.all(
      qa.config.sources
        .filter((source) => kindOf(source) === "network")
        .map(
          async (source) =>
            [loginKey(source), await d.loginStatus({ ...source, kind: "network" })] as const,
        ),
    )
      .then((rows) => {
        if (active) setSaved(Object.fromEntries(rows));
      })
      .catch(() => {
        if (active) setSaved({});
      });
    return () => {
      active = false;
    };
  }, [qa.config.sources, loginRevision]);
  useEffect(() => {
    const refresh = () => {
      try {
        const text = localStorage.getItem(KEY);
        if (text) refreshDraft(normalizeConfig(JSON.parse(text)));
      } catch {
        setDraftError("Settings refresh could not be read; pending changes were retained.");
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === KEY || event.key === null) refresh();
    };
    window.addEventListener("ctqa:settings", refresh);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener("ctqa:settings", refresh);
      window.removeEventListener("storage", storage);
    };
  }, [refreshDraft]);
  useEffect(() => refreshDraft(qa.config), [qa.config, refreshDraft]);
  const set = (c: Partial<UnitConfig>) => {
    if (!savingRef.current) installDraft(editSetupDraft(draftRef.current, c));
  };
  const setSrc = (i: number, s: Partial<Source>) =>
    set({ sources: cfg.sources.map((x, j) => (j === i ? { ...x, ...s } : x)) });
  const setIdentifier = (unitId: string, kind: "serial" | "systemId", value: string) => {
    if (!savingRef.current) {
      try {
        installDraft(editSetupIdentifier(draftRef.current, unitId, kind, value));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not stage identifier");
      }
    }
  };
  const setKind = (i: number, kind: FolderKind) => setSrc(i, { kind });
  const checkConnection = async (source: Source, prefix = "") => {
    try {
      const bridge = desktop();
      if (!bridge) throw Error("NO_DESKTOP");
      const result = await bridge.testFolder(source);
      recordFolderCheck(source, result.ok);
      showOutcome(
        source,
        result.ok
          ? `${prefix}Connected. Folder access verified; QA results were not checked.`
          : `${prefix}Connection failed. ${connectionReason(result.diagnostic)}`,
        !result.ok,
      );
      return result.ok;
    } catch (error) {
      recordFolderCheck(source, false);
      showOutcome(source, `${prefix}${thrownConnectionReason(error)}`, true);
      return false;
    }
  };
  const testConnection = async (source: Source, index: number) => {
    if (savingRef.current || !desktop()) return;
    savingRef.current = true;
    setSaving(true);
    setTesting(index);
    try {
      await checkConnection(source);
    } finally {
      setTesting(undefined);
      savingRef.current = false;
      setSaving(false);
    }
  };
  const save = async (connectSourceId?: string) => {
    if (savingRef.current) return;
    const captured = connectSourceId
      ? draftRef.current.value.sources.find((source) => source.id === connectSourceId)
      : undefined;
    if (connectSourceId && (!captured || !hasFolderPath(captured) || !desktop())) return;
    const selected = captured ? { ...captured } : undefined;
    const password = selected ? (pw[passwordKey(selected)] ?? "") : "";
    savingRef.current = true;
    setSaving(true);
    setDraftError(null);
    let held: Awaited<ReturnType<typeof holdQaWrites>> | undefined;
    let connected = false;
    let published: Source | undefined;
    let phase: "settings" | "credentials" | "connection" = "settings";
    const commit = async (admission?: QaWriteAdmission) => {
      const current = draftRef.current;
      if (qa.reloadRequired || current.conflict)
        throw Error("Settings changed or require reload; pending edits were retained.");
      const next = setup.target();
      const target = selected
        ? next.sources.find((source) => source.id === selected.id)
        : undefined;
      if (
        selected &&
        (!target ||
          target.unitId !== selected.unitId ||
          target.path.trim() !== selected.path.trim() ||
          kindOf(target) !== kindOf(selected) ||
          (target.user ?? "") !== (selected.user ?? ""))
      )
        throw Error("SOURCE_CHANGED");
      const plan = await setup.forSave(next);
      const committed = admission
        ? await qa.saveConfig(next, undefined, current.baseToken, plan, admission)
        : plan
          ? await qa.saveConfig(next, undefined, current.baseToken, plan)
          : await qa.saveConfig(next, undefined, current.baseToken);
      if (selected && !committed) throw Error("SOURCE_CHANGED");
      setup.reset(true);
      const actual = committed ?? next;
      latestConfig.current = actual;
      installDraft(createSetupDraft(actual));
      if (!selected) {
        toast.success(
          desktop()
            ? "Settings saved. Folder reachability and QA health were not checked."
            : "Scanner settings registered in this browser. No computer folders were created or granted access.",
        );
        return;
      }
      // A connect action requires the actual provider-returned committed binding,
      // not a draft or a fallback token. Never attach a password to another row.
      published = committed?.sources.find((source) => source.id === selected.id);
      if (!published || !target || connectionKey(published) !== connectionKey(target))
        throw Error("SOURCE_CHANGED");
      phase = "credentials";
      showOutcome(published, "Settings saved, connecting…");
      const bridge = desktop();
      if (!bridge) throw Error("NO_DESKTOP");
      if (kindOf(published) === "network" && password) {
        await bridge.saveLogin(published, password);
        setPw((current) => ({ ...current, [passwordKey(selected)]: "" }));
        setLoginRevision((value) => value + 1);
      }
      phase = "connection";
      connected = await checkConnection(published, "Settings saved. ");
    };
    try {
      if (selected) {
        showOutcome(selected, "Saving settings…");
        held = await holdQaWrites();
        await held.run(commit);
      } else await commit();
    } catch (error) {
      if (selected) {
        const message =
          phase === "settings"
            ? "Settings were not saved or the committed binding could not be verified. Connection was not attempted."
            : phase === "credentials"
              ? "Settings saved, but the network login could not be saved. Connection was not attempted."
              : "Settings saved. Connection could not be verified.";
        showOutcome(published ?? selected, message, true);
        setDraftError(message);
      } else {
        const message = error instanceof Error ? error.message : "Could not save settings";
        setDraftError(message);
        toast.error(message);
      }
    } finally {
      held?.release();
      savingRef.current = false;
      setSaving(false);
    }
    if (connected) window.dispatchEvent(new Event("ctqa:reconnect"));
  };
  const cancel = () => {
    if (savingRef.current) return;
    setup.reset();
    installDraft(createSetupDraft(latestConfig.current));
    setDraftError(null);
    setPw({});
  };
  const sourceCommitted = (source: Source) =>
    JSON.stringify(qa.config.sources.find((current) => current.id === source.id)) ===
    JSON.stringify(source);
  const saveNetworkLogin = async (source: Source) => {
    try {
      if (!sourceCommitted(source))
        throw Error("Save scanner settings before saving this network login.");
      const bridge = desktop(),
        password = pw[passwordKey(source)];
      if (!bridge || !password) return;
      await bridge.saveLogin(source, password);
      setPw((current) => ({ ...current, [passwordKey(source)]: "" }));
      setLoginRevision((value) => value + 1);
      window.dispatchEvent(new Event("ctqa:reconnect"));
      toast.success("Network login saved");
    } catch {
      toast.error("Could not save the network login.");
    }
  };

  const importSettings = async (file: File | undefined) => {
    if (!file) return;
    try {
      const next = parseSettingsJson(await file.text());
      if (savingRef.current) throw Error("Wait for the current save before importing settings.");
      installDraft(editSetupDraft(draftRef.current, next));
      setPw({});
      toast.success("Settings imported into the pending draft. Save to apply.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not import settings");
    }
  };

  const approveLogin = async (source: Source) => {
    try {
      if (!sourceCommitted(source))
        throw Error("Save scanner settings before approving this login.");
      const approved = await desktop()?.approveLegacyLogin({ ...source, kind: "network" });
      setLoginRevision((value) => value + 1);
      if (approved) {
        window.dispatchEvent(new Event("ctqa:reconnect"));
        toast.success(`Network login approved for ${source.name}`);
      }
    } catch {
      toast.error("Could not approve the saved network login.");
    }
  };

  const exportJson = () => {
    const url = URL.createObjectURL(
      new Blob([buildSettingsJson(cfg)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "Settings.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const backup = () => {
    try {
      const data = makeBackup(qa.overrides, cfg);
      download(`CTQA-backup-${data.createdAt.slice(0, 10)}.json`, JSON.stringify(data, null, 2));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create backup");
    }
  };
  const restore = async (f: File | undefined) => {
    if (!f) return;
    if (draftRef.current.dirty || savingRef.current) {
      toast.error("Save or cancel pending settings before restoring a backup.");
      return;
    }
    const base = draftRef.current;
    savingRef.current = true;
    setSaving(true);
    try {
      const b = parseBackup(await f.text());
      const restored = await qa.saveConfig(b.settings ?? base.value, b.filings, base.baseToken);
      latestConfig.current = restored ?? b.settings ?? base.value;
      installDraft(createSetupDraft(latestConfig.current));
      setPw({});
      const observed = getConnection();
      setConnection({
        state: "idle",
        opened: [],
        checks: Object.fromEntries(
          Object.entries(observed.checks).map(([key, check]) => [key, { ...check, ok: undefined }]),
        ),
      });
      if (desktop()) window.dispatchEvent(new Event("ctqa:reconnect"));
      toast.success(`Restored ${Object.keys(b.filings).length} filing decisions`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const problemReport = () =>
    download(
      "CTQA-problem-report.json",
      exportDiagnostic({
        app: desktop() ? "desktop" : "web",
        reports: qa.reports.length,
        waitingInReview: qa.pending.length + qa.failedImports.length,
      }),
    );

  const renderFolder = (
    { source: s, opened }: ReturnType<typeof folderRows>[number],
    unitName: string,
  ) => {
    const i = cfg.sources.indexOf(s);
    const kind = kindOf(s);
    const check = folderCheck(conn, s);
    const configured = hasFolderPath(s);
    const key = loginKey(s);
    const login = saved[key];
    const secretKey = passwordKey(s);
    return (
      <div
        key={s.id ?? i}
        data-source-id={s.id}
        className="grid items-end gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
      >
        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={`Disconnect folder for ${unitName}`}
          onClick={() => set({ sources: cfg.sources.filter((_, j) => j !== i) })}
        >
          <Trash2 />
          <span className="sr-only">Disconnect folder</span>
        </Button>
        <label className="text-sm sm:col-span-3">
          Folder path
          <input
            className={`${inp} mt-1 font-mono`}
            value={s.path}
            onChange={(e) => setSrc(i, { path: e.target.value })}
            placeholder={
              kind === "local"
                ? String.raw`C:\Users\you\Desktop\QA or E:\EXCITE-ED`
                : String.raw`\\server\share`
            }
          />
        </label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
          {isDesktop ? (
            <>
              <Button variant="outline" onClick={() => void setup.choose(s.id!, "existing")}>
                Choose existing folder for {unitName}
              </Button>
              {setup.chosen.includes(s.id!) && (
                <span className="text-xs">Explicit folder selection pending Save</span>
              )}
            </>
          ) : (
            <span className="text-xs">
              Folder label only; use Folders to request browser access.
            </span>
          )}
          <span className="text-sm text-muted-foreground">Folder type</span>
          <div
            role="group"
            aria-label={`Folder type for ${s.name}`}
            className="inline-flex rounded-md border p-0.5"
          >
            {(["local", "network"] as FolderKind[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(i, k)}
                className={`rounded px-3 py-1.5 text-sm font-medium ${kind === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">{KIND_HINT[kind]}</span>
          {isDesktop && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                !qa.settingsReady ||
                !sourceCommitted(s) ||
                !configured ||
                testing !== undefined ||
                (kind === "network" && Boolean(pw[secretKey]))
              }
              onClick={() => void testConnection(s, i)}
            >
              {testing === i ? "Testing…" : "Test connection"}
            </Button>
          )}
          {check?.ok === false ? (
            <Pill tone="bad">Last check failed</Pill>
          ) : check?.ok ? (
            <Pill tone="ok">Folder reachable</Pill>
          ) : opened ? (
            <Pill tone="ok">Folder opened</Pill>
          ) : (
            <Pill tone="muted">{configured ? "Awaiting check" : "Folder not set"}</Pill>
          )}
          {check?.successfulAt && (
            <time className="text-xs text-muted-foreground" dateTime={check.successfulAt}>
              Last successful check{" "}
              {new Date(check.successfulAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          )}
        </div>
        {outcome(s) && (
          <p role={outcome(s)!.failed ? "alert" : "status"} className="text-sm sm:col-span-3">
            {outcome(s)!.message}
          </p>
        )}
        {kind === "network" && (
          <div className="grid gap-2 sm:col-span-3 sm:grid-cols-2">
            <label className="text-sm">
              Username
              <input
                className={`${inp} mt-1`}
                placeholder="HOSPITAL\\username"
                autoComplete="off"
                value={s.user ?? ""}
                onChange={(e) => setSrc(i, { user: e.target.value })}
              />
            </label>
            <label className="text-sm">
              Password
              <input
                type="password"
                className={`${inp} mt-1`}
                autoComplete="new-password"
                disabled={!isDesktop}
                placeholder={
                  !isDesktop
                    ? "Only in the desktop program"
                    : login === "saved"
                      ? "Saved for this share"
                      : "Network password"
                }
                value={pw[secretKey] ?? ""}
                onChange={(e) => setPw((o) => ({ ...o, [secretKey]: e.target.value }))}
              />
            </label>
            <details className="sm:col-span-2">
              <summary>Saved login options</summary>
              <Button
                type="button"
                variant="outline"
                disabled={!isDesktop || !sourceCommitted(s) || !pw[secretKey]}
                onClick={() => void saveNetworkLogin(s)}
              >
                Save network login
              </Button>
              {!sourceCommitted(s) && (
                <p className="text-sm">
                  Save scanner settings before testing or changing this folder's login.
                </p>
              )}
              {login === "legacy" && (
                <div className="space-y-2 text-sm sm:col-span-2">
                  <p>
                    Approve {s.user ? <strong>{s.user}</strong> : "your Windows account"} for{" "}
                    <span className="break-all font-mono">{s.path.trim()}</span>.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!sourceCommitted(s)}
                    onClick={() => void approveLogin(s)}
                  >
                    Use saved login for this share
                  </Button>
                </div>
              )}
              {login === "required" && (
                <p className="text-sm">
                  Enter a login and use Save &amp; connect, or approve an existing login here.
                </p>
              )}
            </details>
          </div>
        )}
        {isDesktop && (
          <Button
            disabled={!qa.settingsReady || qa.reloadRequired || draft.conflict || !configured}
            onClick={() => void save(s.id)}
          >
            Save &amp; connect
          </Button>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="sticky top-0 z-10 bg-background py-2">
        <PageHeader eyebrow="Settings" title="Settings">
          <Button
            variant="outline"
            disabled={!qa.settingsReady || qa.reloadRequired || saving || draft.conflict}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
          <Button
            variant="outline"
            disabled={saving || (setup.begun && !qa.settingsReady)}
            onClick={cancel}
          >
            Cancel pending changes
          </Button>
        </PageHeader>
      </div>
      <p className="mb-3 text-sm">
        Scanner, folder, username and schedule edits stay pending until either Save action. Choose
        an existing folder; no folders are created.
      </p>
      <p className="mb-3 text-sm">
        Save &amp; connect saves all pending settings, saves an entered login and checks only the
        chosen folder in one action. No separate Save is needed. Use Save all settings for offline
        changes. Passwords stay on this computer.
      </p>
      {!isDesktop && (
        <Link to="/folders" className="text-sm underline">
          Choose report folders for this browser session
        </Link>
      )}
      {qa.startupError && (
        <p role="alert">
          Folder/settings recovery is paused. Pending edits are retained. Do not delete folders or
          recovery files; resolve recovery before saving again.
        </p>
      )}
      {draft.dirty && <p role="status">Unsaved settings changes</p>}
      {draft.conflict && (
        <p role="alert">
          Settings changed elsewhere; pending edits were retained. Cancel discards edits only and
          does not reload the provider. Reload the app if saving is paused.
        </p>
      )}
      {qa.reloadRequired && (
        <p role="alert">
          Reload required before saving. Cancel cannot restore saving or scanning. A user-chosen
          reload discards unsaved edits; nothing will reload automatically.
        </p>
      )}
      {draftError && <p role="alert">{draftError}</p>}
      <fieldset disabled={saving || !qa.settingsReady} className="min-w-0">
        <section aria-label="Scanners" className="mb-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Scanners</h2>
            <Button onClick={addScanner}>
              <Plus />
              Add scanner
            </Button>
          </div>
          {cfg.units
            .filter((unit) => !unit.retired)
            .map((unit) => (
              <section
                aria-label={`Scanner ${unit.name}`}
                key={unit.id}
                data-unit-id={unit.id}
                className="space-y-3 rounded-lg border bg-card p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-semibold">{unitDisplayName(unit, cfg.units)}</h3>
                    <p className="text-xs text-muted-foreground">
                      {SCANNERS.find((model) => model.id === unit.model)?.name ??
                        "Model not selected"}{" "}
                      ·{" "}
                      {(() => {
                        const primary = cfg.sources.find((source) => source.unitId === unit.id);
                        return primary
                          ? (outcome(primary)?.message ??
                              (folderCheck(conn, primary)?.ok ? "Folder reachable" : "Not checked"))
                          : "No folder";
                      })()}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    aria-expanded={editorId === unit.id}
                    onClick={() => {
                      if (!savingRef.current) setEditing(unit.id);
                    }}
                  >
                    Edit {unit.name}
                  </Button>
                </div>
                <div
                  hidden={editorId !== unit.id}
                  className="space-y-3"
                  data-scanner-editor={unit.id}
                >
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="block">
                      Scanner name
                      <input
                        className={inp}
                        value={unit.name}
                        onChange={(e) =>
                          !savingRef.current &&
                          installDraft(
                            editSetupUnit(draftRef.current, unit.id, { name: e.target.value }),
                          )
                        }
                      />
                    </label>
                    <label className="block">
                      Scanner model
                      <select
                        className={inp}
                        value={unit.model ?? ""}
                        disabled={qa.config.units.some(
                          (old) => old.id === unit.id && !old.provisional,
                        )}
                        onChange={(e) =>
                          set({
                            units: cfg.units.map((item) =>
                              item.id === unit.id
                                ? {
                                    ...item,
                                    model: e.target.value as ScannerId,
                                    provisional: false,
                                  }
                                : item,
                            ),
                            sources: cfg.sources.map((source) =>
                              source.unitId === unit.id
                                ? { ...source, scanner: e.target.value as ScannerId }
                                : source,
                            ),
                          })
                        }
                      >
                        <option value="" disabled>
                          Choose model
                        </option>
                        {SCANNERS.map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {unit.provisional && (
                    <div className="space-y-2 text-sm">
                      <p>
                        Confirm the physical scanner's model before intake. Unassigned historical
                        reports remain in Review; choosing a model does not assign them.
                      </p>
                      <Button
                        variant="outline"
                        disabled={!unit.model}
                        onClick={() =>
                          set({
                            units: cfg.units.map((item) =>
                              item.id === unit.id ? { ...item, provisional: false } : item,
                            ),
                          })
                        }
                      >
                        Confirm selected model on Save
                      </Button>
                    </div>
                  )}
                  {folderRows(cfg.sources, conn.opened)
                    .filter(({ source }) => source.unitId === unit.id)
                    .slice(0, 1)
                    .map((row) => renderFolder(row, unit.name))}
                  <details className="space-y-2 text-sm">
                    <summary>Advanced scanner details & additional folders</summary>
                    {folderRows(cfg.sources, conn.opened)
                      .filter(({ source }) => source.unitId === unit.id)
                      .slice(1)
                      .map((row) => renderFolder(row, unit.name))}
                    <label className="block">
                      Scanner location (optional)
                      <input
                        className={inp}
                        value={unit.location ?? ""}
                        onChange={(e) =>
                          !savingRef.current &&
                          installDraft(
                            editSetupUnit(draftRef.current, unit.id, { location: e.target.value }),
                          )
                        }
                      />
                    </label>
                    <label className="block">
                      Configured serial
                      <input
                        className={inp}
                        value={unit.serial ?? ""}
                        onChange={(e) => setIdentifier(unit.id, "serial", e.target.value)}
                      />
                    </label>
                    <label className="block">
                      Configured system ID
                      <input
                        className={inp}
                        value={unit.systemId ?? ""}
                        onChange={(e) => setIdentifier(unit.id, "systemId", e.target.value)}
                      />
                    </label>
                    <p className="break-all">Saved-copy root: QA Library / {unit.archiveRoot}</p>
                    <p>
                      Renaming does not move saved reports. Serial and system IDs distinguish
                      same-model machines; names never establish physical identity.
                    </p>
                    <Button
                      variant="outline"
                      disabled={unit.provisional}
                      onClick={() => addFolder(unit.id)}
                    >
                      Add another existing folder
                    </Button>
                  </details>
                  <Button
                    variant="outline"
                    onClick={() =>
                      set({
                        units: cfg.units.map((item) =>
                          item.id === unit.id ? { ...item, retired: true } : item,
                        ),
                        sources: cfg.sources.filter((source) => source.unitId !== unit.id),
                      })
                    }
                  >
                    <Trash2 />
                    Remove scanner
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    Remove takes effect on Save. Saved reports and history are retained.
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      onClick={() => void save()}
                      disabled={!qa.settingsReady || qa.reloadRequired || draft.conflict}
                    >
                      Save all settings
                    </Button>
                    <Button variant="outline" onClick={cancel}>
                      Cancel
                    </Button>
                  </div>
                </div>
              </section>
            ))}
          {cfg.units.some((unit) => unit.retired) && (
            <details>
              <summary>Retired scanner history</summary>
              {cfg.units
                .filter((unit) => unit.retired)
                .map((unit) => (
                  <p key={unit.id}>{unitDisplayName(unit, cfg.units)} — saved reports retained</p>
                ))}
              <Link to="/reports" className="underline">
                View historical reports
              </Link>
            </details>
          )}
        </section>
        <Tabs defaultValue="network">
          <TabsList className="mb-4 flex h-auto flex-wrap">
            <TabsTrigger value="network">Settings files</TabsTrigger>
            <TabsTrigger value="schedule">Schedule</TabsTrigger>
            <TabsTrigger value="appearance">Appearance</TabsTrigger>
            <TabsTrigger value="backup">Backup & help</TabsTrigger>
            <TabsTrigger value="log">Activity log</TabsTrigger>
            <TabsTrigger value="usb">Portable / USB</TabsTrigger>
          </TabsList>
          <TabsContent value="network">
            <p className="mt-3 text-sm text-muted-foreground">
              Windows saves Settings.json next to the program. Copy that file beside the executable
              before launching, or import it here. Passwords stay encrypted on this PC.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" onClick={exportJson}>
                Download Settings.json
              </Button>
              <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm font-medium hover:bg-muted">
                <Upload className="size-4" />
                Import Settings.json
                <input
                  type="file"
                  accept=".json,application/json"
                  className="sr-only"
                  onChange={(e) => {
                    void importSettings(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
          </TabsContent>
          <TabsContent value="schedule">
            <section className="grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-3">
              <label className="text-sm">
                Monthly due day
                <input
                  type="number"
                  min={1}
                  max={28}
                  className={`${inp} mt-1`}
                  value={cfg.dueDay}
                  onChange={(e) => set({ dueDay: Number(e.target.value) })}
                />
              </label>
              <label className="text-sm">
                Daily QA expected
                <select
                  className={`${inp} mt-1`}
                  value={cfg.days}
                  onChange={(e) => set({ days: e.target.value as Config["days"] })}
                >
                  <option value="every">Every day</option>
                  <option value="weekdays">Weekdays</option>
                </select>
              </label>
              <label className="text-sm">
                Check folders
                <select
                  className={`${inp} mt-1`}
                  value={cfg.sync}
                  onChange={(e) => set({ sync: e.target.value as Config["sync"] })}
                >
                  <option value="launch">On launch only</option>
                  <option value="15">Every 15 min</option>
                  <option value="30">Every 30 min</option>
                  <option value="60">Every hour</option>
                </select>
              </label>
            </section>
          </TabsContent>
          <TabsContent value="appearance">
            <p className="mb-3 text-sm">
              Appearance applies immediately, separately from the scanner settings draft.
            </p>
            <section className="space-y-3 rounded-lg border bg-card p-4">
              <label className="flex items-center justify-between gap-4">
                <span>
                  <b className="font-medium">Dark mode</b>
                  <br />
                  <span className="text-sm text-muted-foreground">
                    Easier on the eyes in dim rooms.
                  </span>
                </span>
                <input
                  type="checkbox"
                  className="size-5"
                  checked={qa.theme === "dark"}
                  onChange={qa.toggleTheme}
                />
              </label>
              <label className="flex items-center justify-between gap-4">
                <span>
                  <b className="font-medium">Compact spacing</b>
                  <br />
                  <span className="text-sm text-muted-foreground">Fit more rows on screen.</span>
                </span>
                <input
                  type="checkbox"
                  className="size-5"
                  checked={qa.compact}
                  onChange={qa.toggleCompact}
                />
              </label>
            </section>
          </TabsContent>
          <TabsContent value="backup">
            <section className="mb-4 rounded-lg border bg-card p-4">
              <h2 className="mb-1 font-medium">Backup</h2>
              <p className="mb-3 text-sm text-muted-foreground">
                Saves your filing decisions and settings in one file (no PDFs, no password).
              </p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={backup}>Download backup</Button>
                <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-md border px-4 text-sm font-medium hover:bg-muted">
                  <Upload className="size-4" />
                  Restore backup
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="sr-only"
                    onChange={(e) => {
                      void restore(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
            </section>
            {isDesktop && (
              <DriveBackup
                backupJson={() => JSON.stringify(makeBackup(qa.overrides, cfg), null, 2)}
              />
            )}
            {isDesktop && (
              <section className="mb-4 rounded-lg border bg-card p-4">
                <h2 className="mb-1 font-medium">Windows updates</h2>
                <p className="mb-3 text-sm text-muted-foreground">
                  Close the app, extract the smaller Update ZIP, then open Apply-Update.cmd and
                  select the program folder.
                </p>
                <Button variant="outline" asChild>
                  <a
                    href="https://github.com/rtariq2015/CT-QA-Manager/releases/latest"
                    target="_blank"
                    rel="noreferrer"
                  >
                    View Windows downloads
                  </a>
                </Button>
              </section>
            )}
            <section className="rounded-lg border bg-card p-4">
              <h2 className="mb-1 font-medium">Problem report</h2>
              <p className="mb-3 text-sm text-muted-foreground">
                Download recent scan totals, timings, and error codes for troubleshooting. The
                export omits PDF contents, filenames, and folder paths.
              </p>
              <Button variant="outline" onClick={problemReport}>
                Download problem report
              </Button>
            </section>
          </TabsContent>
          <TabsContent value="log">
            <section className="rounded-lg border bg-card p-4">
              <LiveLogView tall />
            </section>
          </TabsContent>
          <TabsContent value="usb">
            <section className="rounded-lg border bg-card p-4 text-sm">
              {isDesktop ? (
                <>
                  <h2 className="mb-1 font-medium">Carry the Windows program on a USB stick</h2>
                  <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
                    <li>
                      Copy the entire extracted CT QA Manager program folder onto the USB stick.
                    </li>
                    <li>
                      On the Windows PC, open the copied folder and double-click{" "}
                      <b className="text-foreground">CT QA Manager.exe</b>.
                    </li>
                    <li>
                      Go to Folders → Import from folder and select the folder containing your
                      scanner PDFs.
                    </li>
                  </ol>
                </>
              ) : (
                <>
                  <h2 className="mb-1 font-medium">USB report folders and web shortcut</h2>
                  <ol className="mb-3 list-decimal space-y-1 pl-5 text-muted-foreground">
                    <li>Download the ZIP and extract its contents onto the USB stick.</li>
                    <li>
                      Put scanner PDFs in the <b className="text-foreground">Reports</b> folder.
                    </li>
                    <li>
                      On a Windows PC with access to this site, double-click{" "}
                      <b className="text-foreground">Start CT QA.bat</b>.
                    </li>
                    <li>Go to Folders → Import from folder and select the USB's Reports folder.</li>
                  </ol>
                  <Button disabled={usbBusy} onClick={() => void exportUsb()}>
                    Download USB folders and shortcut
                  </Button>
                </>
              )}
            </section>
          </TabsContent>
        </Tabs>
      </fieldset>
    </div>
  );
}
