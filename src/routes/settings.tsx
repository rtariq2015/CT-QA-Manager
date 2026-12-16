import { useScannerSetup } from "@/components/qa/useScannerSetup";
import { SCANNER_FOLDER } from "@/lib/qa-library";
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
import { desktop, type LoginStatus } from "@/lib/qa-desktop";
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
  const setup = useScannerSetup({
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
  const [adding, setAdding] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftLocation, setDraftLocation] = useState("");
  const [draftModel, setDraftModel] = useState<ScannerId>("xcite");
  const [draftPath, setDraftPath] = useState("");
  const [draftKind, setDraftKind] = useState<FolderKind>("local");
  const [draftSerial, setDraftSerial] = useState("");
  const [linkUnit, setLinkUnit] = useState("");
  const addScanner = () => {
    if (savingRef.current) return;
    try {
      installDraft(
        addSetupScanner(
          draftRef.current,
          draftName,
          draftModel,
          draftPath,
          draftKind,
          draftSerial,
          draftLocation,
        ),
      );
      setAdding(false);
      setDraftName("");
      setDraftLocation("");
      setDraftPath("");
      setDraftSerial("");
      setDraftError(null);
    } catch (error) {
      toast.error(String(error));
    }
  };
  const linkFolder = () => {
    if (savingRef.current) return;
    try {
      installDraft(linkSetupFolder(draftRef.current, linkUnit, draftPath, draftKind));
      setDraftPath("");
      setDraftError(null);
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
  const testConnection = async (source: Source, index: number) => {
    const bridge = desktop();
    if (!bridge || testing !== undefined) return;
    setTesting(index);
    try {
      const result = await bridge.testFolder({
        ...source,
        path: source.path.trim(),
        kind: kindOf(source),
      });
      recordFolderCheck(source, result.ok);
      if (result.ok) toast.success(`${source.name}: folder is reachable`);
      else {
        const message = result.error ?? `${source.name}: folder could not be reached`;
        log("warning", "folder", message);
        toast.error(message);
      }
    } catch {
      recordFolderCheck(source, false);
      toast.error(`${source.name}: test could not be completed`);
    } finally {
      setTesting(undefined);
    }
  };
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setDraftError(null);
    try {
      const current = draftRef.current;
      if (qa.reloadRequired)
        throw new Error(
          "Reload required before saving. Cancel only discards pending edits; it does not reload the settings registry.",
        );
      if (current.conflict)
        throw new Error(
          "Settings changed elsewhere; pending edits were retained. Cancel discards edits only; reloading the app may be required before saving.",
        );
      const next = setup.target();
      const plan = await setup.forSave(next);
      const committed = plan
        ? await qa.saveConfig(next, undefined, current.baseToken, plan)
        : await qa.saveConfig(next, undefined, current.baseToken);
      setup.reset(true);
      latestConfig.current = committed ?? next;
      installDraft(createSetupDraft(committed ?? next));
      toast.success(
        desktop()
          ? "Settings saved. Folder reachability and QA health were not checked."
          : "Scanner settings registered in this browser. No computer folders were created or granted access.",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save settings";
      setDraftError(message);
      toast.error(message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const cancel = () => {
    if (savingRef.current) return;
    setup.reset();
    installDraft(createSetupDraft(latestConfig.current));
    setDraftError(null);
    setAdding(false);
    setDraftName("");
    setDraftLocation("");
    setDraftPath("");
    setDraftSerial("");
    setLinkUnit("");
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
        password = pw[loginKey(source)];
      if (!bridge || !password) return;
      await bridge.saveLogin(source, password);
      setPw((current) => ({ ...current, [loginKey(source)]: "" }));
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

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader eyebrow="Settings" title="Settings">
        <Button
          disabled={
            !qa.settingsReady ||
            qa.reloadRequired ||
            saving ||
            adding ||
            Boolean(draftPath.trim()) ||
            draft.conflict
          }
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
      <p className="mb-3 text-sm">
        Scanner, folder, username and schedule edits stay pending until Save. Add and Link do not
        create folders or check connections.
      </p>
      <p className="mb-3 text-sm">{setup.capability.reason}</p>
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
        <section aria-label="Physical scanners" className="mb-5 space-y-3 rounded border p-4">
          <h2 className="font-semibold">Physical scanners</h2>
          <Button disabled={!qa.settingsReady} onClick={() => setAdding(true)}>
            <Plus />
            Add scanner
          </Button>
          {adding && (
            <div className="grid gap-2 sm:grid-cols-2">
              <label>
                Scanner name
                <input
                  className={inp}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                />
              </label>
              <label>
                Scanner location (optional)
                <input
                  className={inp}
                  value={draftLocation}
                  onChange={(e) => setDraftLocation(e.target.value)}
                />
              </label>
              <label>
                Scanner model
                <select
                  className={inp}
                  value={draftModel}
                  onChange={(e) => setDraftModel(e.target.value as ScannerId)}
                >
                  {SCANNERS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Scanner folder
                <input
                  className={inp}
                  value={draftPath}
                  readOnly={isDesktop}
                  placeholder={
                    isDesktop
                      ? "Select the folder after adding this scanner"
                      : "Optional folder label; no permission is saved"
                  }
                  onChange={(e) => setDraftPath(e.target.value)}
                />
              </label>
              <label>
                Folder kind
                <select
                  className={inp}
                  value={draftKind}
                  onChange={(e) => setDraftKind(e.target.value as FolderKind)}
                >
                  <option value="local">Local</option>
                  <option value="network">Network</option>
                </select>
              </label>
              <label>
                Configured serial (optional)
                <input
                  className={inp}
                  value={draftSerial}
                  onChange={(e) => setDraftSerial(e.target.value)}
                />
              </label>
              <Button disabled={!qa.settingsReady} onClick={addScanner}>
                Add scanner to draft
              </Button>
            </div>
          )}
          {(cfg.units ?? []).map((unit) => (
            <div key={unit.id} data-unit-id={unit.id} className="flex flex-wrap items-center gap-2">
              <label>
                Scanner display name
                <input
                  className={inp}
                  value={unit.name}
                  onChange={(e) =>
                    !savingRef.current &&
                    installDraft(editSetupUnit(draftRef.current, unit.id, { name: e.target.value }))
                  }
                />
              </label>
              <label>
                Scanner location
                <input
                  className={inp}
                  value={unit.location ?? ""}
                  onChange={(e) => {
                    if (!savingRef.current)
                      installDraft(
                        editSetupUnit(draftRef.current, unit.id, { location: e.target.value }),
                      );
                  }}
                />
              </label>
              <p className="w-full text-sm font-medium">{unitDisplayName(unit, cfg.units)}</p>
              <p className="w-full break-all text-xs">
                Future saved-copy root: QA Library / {unit.archiveRoot}
              </p>
              <p className="w-full text-xs text-muted-foreground">
                {unit.archiveNaming
                  ? "Renaming does not move existing saved reports."
                  : `Legacy layout: ${unit.model ? SCANNER_FOLDER[unit.model] : "unassigned"}. Historical stored folders may differ${unit.model === "drive" ? " (MDP Building / CT Drive)" : ""}; their paths are retained and are not renamed or adopted.`}
              </p>
              {unit.provisional && (
                <label>
                  Confirm model
                  <select
                    value={unit.model ?? ""}
                    onChange={(e) =>
                      set({
                        units: cfg.units!.map((u) =>
                          u.id === unit.id ? { ...u, model: e.target.value as ScannerId } : u,
                        ),
                        sources: cfg.sources.map((s) =>
                          s.unitId === unit.id ? { ...s, scanner: e.target.value as ScannerId } : s,
                        ),
                      })
                    }
                  >
                    <option value="">Choose model</option>
                    {SCANNERS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Configured serial
                <input
                  className={inp}
                  value={unit.serial ?? ""}
                  onChange={(e) => setIdentifier(unit.id, "serial", e.target.value)}
                />
              </label>
              <label>
                Configured system ID
                <input
                  className={inp}
                  value={unit.systemId ?? ""}
                  onChange={(e) => setIdentifier(unit.id, "systemId", e.target.value)}
                />
              </label>
              {unit.serial &&
                cfg.units!.filter((u) => u.model === unit.model && u.serial === unit.serial)
                  .length > 1 && (
                  <span className="text-warn">
                    Duplicate serial — automatic association is blocked
                  </span>
                )}
              <span>
                {unit.model ?? "Model not chosen"}
                {unit.provisional ? " · provisional (history remains unassigned)" : ""}
                {unit.retired ? " · retired" : ""}
              </span>
              {unit.provisional && (
                <Button
                  disabled={
                    !unit.model ||
                    qa.config.units.find((old) => old.id === unit.id)?.model !== unit.model
                  }
                  onClick={() =>
                    set({
                      units: cfg.units!.map((u) =>
                        u.id === unit.id ? { ...u, provisional: false } : u,
                      ),
                    })
                  }
                >
                  Confirm this scanner
                </Button>
              )}
              {!unit.retired && (
                <Button
                  variant="outline"
                  onClick={() =>
                    set({
                      units: cfg.units!.map((u) =>
                        u.id === unit.id ? { ...u, retired: true } : u,
                      ),
                    })
                  }
                >
                  Retire scanner
                </Button>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <label>
              Link folder to scanner
              <select
                className={inp}
                value={linkUnit}
                onChange={(e) => setLinkUnit(e.target.value)}
              >
                <option value="">Choose physical scanner</option>
                {cfg.units
                  .filter((u) => !u.retired && !u.provisional)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {unitDisplayName(u, cfg.units)}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Additional folder kind
              <select
                className={inp}
                value={draftKind}
                onChange={(e) => setDraftKind(e.target.value as FolderKind)}
              >
                <option value="local">Local</option>
                <option value="network">Network</option>
              </select>
            </label>
            <label>
              Additional folder path
              <input
                className={inp}
                value={draftPath}
                readOnly={isDesktop}
                placeholder={
                  isDesktop ? "Choose the folder after linking" : "Optional folder label only"
                }
                onChange={(e) => setDraftPath(e.target.value)}
              />
            </label>
            <Button disabled={!qa.settingsReady} onClick={linkFolder}>
              Link folder
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Saving a scanner does not verify folder reachability or QA health. Retired and legacy
            report histories remain available.
          </p>
        </section>

        {isDesktop && (
          <section className="mb-4 space-y-2 rounded border p-4" aria-label="Folder setup preview">
            <h2 className="font-semibold">Review folders before Save</h2>
            <p className="text-sm">
              Choose each new or changed intake explicitly. Saved copies use the separate library
              root. Preview creates nothing.
            </p>
            <Button variant="outline" onClick={() => void setup.prepare()}>
              Preview folder changes
            </Button>
            {setup.preview && (
              <div role="status" className="space-y-2 text-sm">
                <p>These exact paths are ready for the pending Save:</p>
                {setup.preview.intakes.map((row) => (
                  <p key={row.sourceId} className="break-all">
                    Reports arrive here: {row.path}
                  </p>
                ))}
                {setup.preview.archives.map((path) => (
                  <p key={path} className="break-all">
                    New saved copies go here: {path}
                  </p>
                ))}
                {!setup.preview.archives.length && (
                  <p>
                    Existing saved-copy roots stay unchanged. No new library folders are created.
                  </p>
                )}
              </div>
            )}
          </section>
        )}
        <Tabs defaultValue="network">
          <TabsList className="mb-4 flex h-auto flex-wrap">
            <TabsTrigger value="network">Scanner folders</TabsTrigger>
            <TabsTrigger value="schedule">Schedule</TabsTrigger>
            <TabsTrigger value="appearance">Appearance</TabsTrigger>
            <TabsTrigger value="backup">Backup & help</TabsTrigger>
            <TabsTrigger value="log">Activity log</TabsTrigger>
            <TabsTrigger value="usb">Portable / USB</TabsTrigger>
          </TabsList>
          <TabsContent value="network">
            <section className="mb-6 rounded-lg border bg-card p-4">
              <h2 className="mb-1 font-medium">Scanner connections</h2>
              <p className="mb-4 text-sm text-muted-foreground">
                Folders are linked explicitly to physical scanners. Their current scanner names
                appear on Today and in the top bar; folder names stay independent.{" "}
                {isDesktop ? (
                  "Save the network login before testing a share."
                ) : (
                  <Link to="/folders" className="underline">
                    Import reports from a folder.
                  </Link>
                )}
              </p>
              <div className="space-y-5">
                {folderRows(cfg.sources, conn.opened).map(({ source: s, opened }, i) => {
                  const kind = kindOf(s);
                  const check = folderCheck(conn, s);
                  const configured = hasFolderPath(s);
                  const key = loginKey(s);
                  const login = saved[key];
                  return (
                    <div
                      key={s.id ?? i}
                      data-source-id={s.id}
                      className="grid items-end gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                    >
                      <label className="text-sm">
                        Folder label (independent of scanner name)
                        <input
                          className={`${inp} mt-1`}
                          value={s.name}
                          onChange={(e) => setSrc(i, { name: e.target.value })}
                        />
                      </label>
                      <label className="text-sm">
                        Folder scanner
                        <select
                          className={`${inp} mt-1`}
                          value={s.unitId ?? ""}
                          onChange={(e) => {
                            const unit = cfg.units?.find((u) => u.id === e.target.value);
                            if (unit)
                              setSrc(i, {
                                unitId: unit.id,
                                ...(unit.model ? { scanner: unit.model } : {}),
                              });
                          }}
                        >
                          {(cfg.units ?? []).map((u) => (
                            <option key={u.id} disabled={u.retired} value={u.id}>
                              {unitDisplayName(u, cfg.units ?? [])} · {u.model ?? "unconfirmed"}
                              {u.retired ? " · retired" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Button
                        variant="outline"
                        size="icon"
                        className="size-11"
                        aria-label={`Remove folder for ${s.name}`}
                        onClick={() => set({ sources: cfg.sources.filter((_, j) => j !== i) })}
                      >
                        <Trash2 />
                      </Button>
                      <label className="text-sm sm:col-span-3">
                        Folder path
                        <input
                          className={`${inp} mt-1 font-mono`}
                          value={s.path}
                          readOnly={isDesktop}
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
                            <Button
                              variant="outline"
                              onClick={() => void setup.choose(s.id!, "existing")}
                            >
                              Choose existing folder for {s.name}
                            </Button>
                            <Button
                              variant="outline"
                              disabled={!setup.capability.managed}
                              onClick={() => void setup.choose(s.id!, "managed")}
                            >
                              Create local child for {s.name}
                            </Button>
                            {setup.chosen.includes(s.id!) && (
                              <span className="text-xs">
                                Explicit folder selection pending Save
                              </span>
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
                              (kind === "network" && Boolean(pw[key]))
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
                          <Pill tone="muted">
                            {configured ? "Awaiting check" : "Folder not set"}
                          </Pill>
                        )}
                        {check?.successfulAt && (
                          <time
                            className="text-xs text-muted-foreground"
                            dateTime={check.successfulAt}
                          >
                            Last successful check{" "}
                            {new Date(check.successfulAt).toLocaleString(undefined, {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                          </time>
                        )}
                      </div>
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
                              value={pw[key] ?? ""}
                              onChange={(e) => setPw((o) => ({ ...o, [key]: e.target.value }))}
                            />
                          </label>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={!isDesktop || !sourceCommitted(s) || !pw[key]}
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
                                Approve{" "}
                                {s.user ? <strong>{s.user}</strong> : "your Windows account"} for{" "}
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
                            <p className="text-sm text-warn-foreground dark:text-warn sm:col-span-2">
                              Save scanner settings first, then use the separate Save network login
                              button.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-sm">
                Use “Link folder” above to explicitly attach an additional folder to a physical
                scanner.
              </p>
            </section>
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
