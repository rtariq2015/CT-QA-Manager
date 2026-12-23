import { requestFolderRefresh } from "@/components/qa/settings/connection";
import { toast } from "sonner";
import { makeBackup, parseBackup } from "@/lib/qa-backup";
import { desktop } from "@/lib/qa-desktop";
import { download } from "@/lib/qa-library";
import { exportDiagnostic, getConnection, setConnection } from "@/lib/qa-logger";
import { buildSettingsJson, parseSettingsJson } from "@/lib/qa-settings";
import { createSetupDraft, editSetupDraft } from "@/lib/qa-setup";
import type { SettingsEditor } from "./useSettingsEditor";

/** Settings.json, backups and the problem report: the files the Settings page reads or downloads. */
export function useSettingsFiles({
  qa,
  cfg,
  draftRef,
  savingRef,
  latestConfig,
  installDraft,
  setSaving,
  setPw,
}: SettingsEditor) {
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
  const downloadJson = (name: string, text: string) => download(name, text, "application/json");
  const exportJson = () => downloadJson("Settings.json", buildSettingsJson(cfg));

  const backup = () => {
    try {
      const data = makeBackup(qa.overrides, cfg);
      downloadJson(
        `CTQA-backup-${data.createdAt.slice(0, 10)}.json`,
        JSON.stringify(data, null, 2),
      );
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
      if (desktop()) requestFolderRefresh();
      toast.success(`Restored ${Object.keys(b.filings).length} filing decisions`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const problemReport = () =>
    downloadJson(
      `CTQA-diagnostic-${new Date().toISOString().slice(0, 10)}.json`,
      exportDiagnostic({
        app: desktop() ? "desktop" : "web",
        reports: qa.reports.length,
        waitingInReview: qa.pending.length + qa.failedImports.length,
      }),
    );
  return { importSettings, exportJson, backup, restore, problemReport };
}
