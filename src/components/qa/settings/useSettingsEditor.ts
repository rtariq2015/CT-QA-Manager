import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useScannerSetup } from "@/components/qa/useScannerSetup";
import { desktop, type LoginStatus } from "@/lib/qa-desktop";
import { folderCheck, getConnection, recordFolderCheck } from "@/lib/qa-logger";
import {
  hasFolderPath,
  kindOf,
  normalizeConfig,
  SETTINGS_KEY,
  type Config,
  type FolderKind,
  type Source,
  type UnitConfig,
} from "@/lib/qa-settings";
import {
  addSetupScanner,
  createSetupDraft,
  editSetupDraft,
  editSetupIdentifier,
  editSetupUnit,
  linkSetupFolder,
  refreshSetupDraft,
  type SetupDraft,
} from "@/lib/qa-setup";
import { SettingsConflictError, SettingsTransactionError } from "@/lib/qa-settings-transaction";
import { useQa } from "@/lib/qa-store";
import { holdQaWrites, type QaWriteAdmission } from "@/lib/qa-write-barrier";
import {
  requestFolderRefresh,
  connectionKey,
  connectionReason,
  loginKey,
  passwordKey,
  thrownConnectionReason,
} from "./connection";

// Only retry a known transient write refusal after the transaction restored its preimage.
function retryableSave(error: unknown) {
  return (
    error instanceof SettingsTransactionError &&
    error.recovered &&
    /(?:Another settings transaction is active|SQLITE_BUSY|database is locked|EBUSY)\b/.test(
      error.message,
    )
  );
}

function saveFailure(error: unknown, verifying: boolean) {
  if (verifying)
    return "Settings were saved, but the saved folder differs from the selection. Reopen Settings and verify the scanner, folder and account.";
  if (error instanceof SettingsConflictError)
    return "Settings changed elsewhere. Reopen the app and check the scanner settings before trying again.";
  if (error instanceof SettingsTransactionError && !error.recovered)
    return "Settings recovery is required. Keep the app folder in place and check Backup & recovery.";
  const reason = error instanceof Error ? error.message : "";
  if (reason === "Folder overlaps another physical scanner's folder")
    return "This folder overlaps another scanner’s folder. Choose a separate report folder for each scanner.";
  if (reason === "SOURCE_CHANGED")
    return "The selected folder or account changed. Check the scanner, folder and account, then try again.";
  if (
    reason === "WRITE_BUSY" ||
    retryableSave(error) ||
    reason === "Settings recovery or another transaction is active"
  )
    return "Settings are busy. Wait for the current operation to finish, then click Connect & Save again.";
  if (error instanceof SettingsTransactionError)
    return "The previous settings were restored. Check that the app folder is writable, then try again.";
  return "Could not save settings. Check the scanner details and folder paths, then use Save at the top of Settings for more information.";
}

/** The Settings page's pending changes, and everything that saves, connects or signs in. */
export function useSettingsEditor() {
  const qa = useQa();
  const [draft, setDraft] = useState(() => createSetupDraft(qa.config));
  const draftRef = useRef(draft),
    latestConfig = useRef(qa.config);
  const [saving, setSaving] = useState(false),
    savingRef = useRef(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [pw, setPw] = useState<Record<string, string>>({});
  const installDraft = useCallback((next: SetupDraft) => {
    // All draft paths, including picker results, imports and external refreshes,
    // must invalidate a pending password before it can follow another account.
    const previous = draftRef.current.value.sources;
    setPw((current) => {
      if (!Object.keys(current).length) return current;
      const kept = { ...current };
      for (const source of previous) {
        const after = next.value.sources.find((x) => x.id === source.id);
        const root = (path: string) =>
          /^\\\\[^\\]+\\[^\\]+/.exec(path.trim().replaceAll("/", "\\"))?.[0].toLowerCase();
        const user = (s: Source) => s.user?.trim().toLowerCase() ?? "";
        if (
          !after ||
          after.unitId !== source.unitId ||
          after.enabled === false ||
          kindOf(after) !== "network" ||
          (root(source.path) && root(source.path) !== root(after.path)) ||
          (user(source) && user(source) !== user(after))
        )
          delete kept[passwordKey(source)];
      }
      return kept;
    });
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
  const editorId = editing;
  const [outcomes, setOutcomes] = useState<
    Record<string, { binding: string; message: string; failed: boolean; checkedAt: string | undefined }>
  >({});
  const outcome = (source: Source) => {
    const found = outcomes[passwordKey(source)];
    return found?.binding === connectionKey(source) ? found : undefined;
  };
  const showOutcome = (source: Source, message: string, failed = false) => {
    const checkedAt = folderCheck(getConnection(), source)?.at;
    setOutcomes((current) => ({
      ...current,
      [passwordKey(source)]: { binding: connectionKey(source), message, failed, checkedAt },
    }));
  };
  const setup = useScannerSetup({
    previewModels: true,
    draft,
    committed: qa.config,
    reports: qa.reports,
    current: () => draftRef.current,
    install: (next) => {
      setDraftError(null);
      installDraft(next);
    },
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
    folderChange: (source, path) => ({
      path,
      ...(source.kindMode === "auto" ||
      (!source.kindMode && !qa.config.sources.some((old) => old.id === source.id))
        ? { kind: /^\\\\|^\/\//.test(path.trim()) ? "network" : "local", kindMode: "auto" }
        : {}),
    }),
    error: (message) => {
      setDraftError(message);
      toast.error(message);
    },
  });
  const addScanner = () => {
    if (savingRef.current) return;
    const next = addSetupScanner(draftRef.current, "New scanner", "xcite", "", "local");
    // No model is confirmed until the user selects one or reads a sample.
    delete next.value.units.at(-1)!.model;
    delete next.value.sources.at(-1)!.scanner;
    next.value.sources.at(-1)!.kindMode = "auto";
    installDraft(next);
    setEditing(next.value.units.at(-1)!.id);
  };
  const addFolder = (unitId: string) => {
    if (savingRef.current) return;
    try {
      const next = linkSetupFolder(draftRef.current, unitId, "", "local");
      next.value.sources.at(-1)!.kindMode = "auto";
      installDraft(next);
      setEditing(unitId);
    } catch (error) {
      toast.error(String(error));
    }
  };
  const [saved, setSaved] = useState<Record<string, LoginStatus>>({});
  const [loginRevision, setLoginRevision] = useState(0);
  const [isDesktop, setIsDesktop] = useState(false);
  const [testing, setTesting] = useState<number>();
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
        const text = localStorage.getItem(SETTINGS_KEY);
        if (text) refreshDraft(normalizeConfig(JSON.parse(text)));
      } catch {
        setDraftError("Settings refresh could not be read; pending changes were retained.");
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === SETTINGS_KEY || event.key === null) refresh();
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
  const setSrc = (i: number, change: Partial<Source>) => {
    const source = cfg.sources[i]!;
    const automatic =
      source.kindMode === "auto" ||
      (!source.kindMode && !qa.config.sources.some((old) => old.id === source.id));
    set({
      sources: cfg.sources.map((x, j) =>
        j === i
          ? {
              ...x,
              ...change,
              ...(change.path !== undefined && automatic
                ? {
                    kind: /^\\\\|^\/\//.test(change.path.trim())
                      ? ("network" as const)
                      : ("local" as const),
                    kindMode: "auto" as const,
                  }
                : {}),
            }
          : x,
      ),
    });
  };
  const editUnit = (unitId: string, change: Parameters<typeof editSetupUnit>[2]) => {
    if (!savingRef.current) installDraft(editSetupUnit(draftRef.current, unitId, change));
  };
  const openEditor = (unitId: string) => {
    if (!savingRef.current) setEditing(editing === unitId ? null : unitId);
  };
  const setIdentifier = (unitId: string, kind: "serial" | "systemId", value: string) => {
    if (!savingRef.current) {
      try {
        installDraft(editSetupIdentifier(draftRef.current, unitId, kind, value));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not stage identifier");
      }
    }
  };
  const setKind = (i: number, kind: FolderKind) => setSrc(i, { kind, kindMode: "manual" });
  const checkConnection = async (source: Source, prefix = "", trial?: string) => {
    try {
      const bridge = desktop();
      if (!bridge) throw Error("NO_DESKTOP");
      const result = trial
        ? await bridge.testFolder(source, trial)
        : await bridge.testFolder(source);
      recordFolderCheck(source, result.ok, result.diagnostic);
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
      await checkConnection(source, "", pw[passwordKey(source)]);
    } finally {
      setTesting(undefined);
      savingRef.current = false;
      setSaving(false);
    }
  };
  const save = async (connectSourceId?: string, remember = false) => {
    if (savingRef.current) return;
    const missing = draftRef.current.value.units.find(
      (u) => !u.retired && !u.model && !qa.config.units.some((old) => old.id === u.id),
    );
    if (missing) {
      setEditing(missing.id);
      setDraftError(
        "Choose a model or detect it from a PDF for " +
          missing.name +
          " before saving. You can also use Choose existing folder to check the PDFs automatically.",
      );
      return;
    }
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
    // Saved settings decide what can be read, so the folders are read again after every save.
    let reread = false;
    let published: Source | undefined;
    let verifying = false;
    let phase: "settings" | "credentials" | "connection" = "settings";
    const commit = async (admission?: QaWriteAdmission) => {
      const current = draftRef.current;
      if (qa.reloadRequired || current.conflict) throw new SettingsConflictError();
      const next = setup.target(qa.today);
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
      const persist = () => qa.saveConfig(next, undefined, current.baseToken, admission);
      const committed = await persist().catch(async (error) => {
        if (!selected || !retryableSave(error)) throw error;
        showOutcome(selected, "Settings are busy. Retrying once…");
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (draftRef.current !== current) throw new SettingsConflictError();
        // Recheck the same base under the original write hold. Never retry a login.
        return persist();
      });
      verifying = true;
      if (selected && !committed) throw Error("SOURCE_CHANGED");
      const actual = committed ?? next;
      latestConfig.current = actual;
      installDraft(createSetupDraft(actual));
      if (!selected) {
        setOutcomes({});
        // A plain Save does not sign in, so a typed password would be lost without a word.
        if (
          actual.sources.some((source) => kindOf(source) === "network" && pw[passwordKey(source)])
        )
          toast.warning(
            "The network password is not saved yet. Use Connect & Save on that folder to sign in.",
          );
        toast.success(
          desktop()
            ? "Settings saved. Reading the scanner folders now."
            : "Scanner settings registered in this browser. No computer folders were created or granted access.",
        );
        reread = Boolean(desktop());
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
        await bridge.saveLogin(published, password, remember);
        setPw((current) => ({ ...current, [passwordKey(selected)]: "" }));
        setLoginRevision((value) => value + 1);
      }
      phase = "connection";
      reread = await checkConnection(published, "Settings saved. ");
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
            ? saveFailure(error, verifying) + " Connection was not attempted."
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
    if (reread) requestFolderRefresh();
  };
  const cancel = () => {
    if (savingRef.current) return;
    installDraft(createSetupDraft(latestConfig.current));
    setDraftError(null);
    setPw({});
  };
  const sourceCommitted = (source: Source) =>
    JSON.stringify(qa.config.sources.find((current) => current.id === source.id)) ===
    JSON.stringify(source);
  const forgetLogin = async (source: Source) => {
    const bridge = desktop();
    if (!bridge || savingRef.current || !sourceCommitted(source)) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await bridge.forgetLogin(source);
      setPw((current) => ({ ...current, [passwordKey(source)]: "" }));
      setLoginRevision((value) => value + 1);
      const current = draftRef.current;
      installDraft(
        editSetupDraft(current, {
          sources: current.value.sources.map((x) =>
            x.id === source.id ? { ...x, user: "", credentialTarget: "" } : x,
          ),
        }),
      );
      toast.success(
        "Login removed for this share and account. Click Connect & Save to use Windows access.",
      );
    } catch {
      toast.error("Could not remove this login. Check the saved folder and try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const approveLogin = async (source: Source) => {
    try {
      if (!sourceCommitted(source))
        throw Error("Save scanner settings before approving this login.");
      const approved = await desktop()?.approveLegacyLogin({ ...source, kind: "network" });
      setLoginRevision((value) => value + 1);
      if (approved) {
        requestFolderRefresh();
        toast.success(`Network login approved for ${source.name}`);
      }
    } catch {
      toast.error("Could not approve the saved network login.");
    }
  };
  return {
    qa,
    draft,
    cfg,
    setup,
    isDesktop,
    saving,
    testing,
    draftError,
    editorId,
    openEditor,
    addScanner,
    addFolder,
    editUnit,
    set,
    setSrc,
    setKind,
    setIdentifier,
    outcome,
    pw,
    setPw,
    saved,
    sourceCommitted,
    testConnection,
    forgetLogin,
    approveLogin,
    save,
    cancel,
    // For replacing the whole draft from a file.
    draftRef,
    savingRef,
    latestConfig,
    installDraft,
    setSaving,
  };
}
export type SettingsEditor = ReturnType<typeof useSettingsEditor>;
