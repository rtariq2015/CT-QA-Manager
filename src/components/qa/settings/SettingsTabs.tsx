import { applyDisplaySize, displaySizes, readDisplaySize } from "@/lib/qa-display";
import { useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { TroubleshootingGuide } from "./TroubleshootingGuide";
import { DriveBackup } from "@/components/qa/DriveBackup";
import { LiveLogView } from "@/components/qa/LiveLog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { makeBackup } from "@/lib/qa-backup";
import { download } from "@/lib/qa-library";
import { log } from "@/lib/qa-logger";
import { buildUsbPackage } from "@/lib/qa-portable";
import type { Config } from "@/lib/qa-settings";
import { inp } from "./styles";
import type { SettingsEditor } from "./useSettingsEditor";
import { useSettingsFiles } from "./useSettingsFiles";

/** Everything on the Settings page below the scanners. */
export function SettingsTabs({ editor }: { editor: SettingsEditor }) {
  const { qa, cfg, set, isDesktop } = editor;
  const { importSettings, exportJson, backup, restore, problemReport } = useSettingsFiles(editor);
  const [size, setSize] = useState(readDisplaySize);
  const [usbBusy, setUsbBusy] = useState(false);
  const exportUsb = async () => {
    setUsbBusy(true);
    try {
      const zip = await buildUsbPackage(cfg, window.location.origin);
      download("CTQA-USB.zip", zip as BlobPart, "application/zip");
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
  return (
    <Tabs
      id="backup-recovery"
      className="scroll-mt-40"
      defaultValue={
        typeof window !== "undefined" && window.location.hash.endsWith("#backup-recovery")
          ? "backup"
          : "general"
      }
    >
      <TabsList className="mb-4 flex h-auto max-w-full flex-wrap">
        <TabsTrigger value="general">General</TabsTrigger>
        <TabsTrigger value="backup">Backup &amp; recovery</TabsTrigger>
        <TabsTrigger value="advanced">Advanced</TabsTrigger>
        <TabsTrigger value="troubleshooting">Troubleshooting</TabsTrigger>
      </TabsList>
      <TabsContent value="general">
        <h2 className="mb-2 font-semibold">Display and schedule</h2>
        {isDesktop && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4">
            <label className="flex items-center gap-3 font-medium">
              Display size
              <select
                aria-label="Display size"
                className="h-10 rounded-md border bg-card px-3"
                value={size}
                onChange={(event) => {
                  const next = displaySizes.find((n) => String(n) === event.target.value);
                  if (!next) return;
                  setSize(next);
                  if (!applyDisplaySize(next)) toast.error("Size changed for this session only.");
                }}
              >
                {displaySizes.map((n) => (
                  <option key={n} value={n}>
                    {n}%
                  </option>
                ))}
              </select>
            </label>
            <span className="text-sm text-muted-foreground">
              Applies immediately on this computer. Choose 100% to reset.
            </span>
          </div>
        )}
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
              <option value="1">Every minute</option>
              <option value="5">Every 5 min (recommended)</option>
              <option value="10">Every 10 min</option>
              <option value="15">Every 15 min</option>
              <option value="30">Every 30 min</option>
              <option value="60">Every hour</option>
            </select>
            <span className="mt-1 block text-xs text-muted-foreground">
              Choose an interval for automatic checks while the app is open.
            </span>
          </label>
        </section>
        <h2 className="mt-5 mb-2 font-semibold">
          Appearance{" "}
          <span className="text-sm font-normal text-muted-foreground">
            · Changes apply immediately
          </span>
        </h2>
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
        {isDesktop && (
          <DriveBackup backupJson={() => JSON.stringify(makeBackup(qa.overrides, cfg), null, 2)} />
        )}
        <section className="mb-4 rounded-lg border bg-card p-4">
          <h2 className="mb-1 font-medium">Settings and filing decisions only</h2>
          <p className="mb-3 text-sm text-muted-foreground">
            This JSON file excludes report PDFs and passwords.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={backup}>
              Download settings and filing decisions
            </Button>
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
          <section className="mb-4 rounded-lg border bg-card p-4">
            <h2 className="mb-1 font-medium">Windows updates</h2>
            <p className="mb-3 text-sm text-muted-foreground">
              Keep 5.9.15 closed and backed up. Extract the full 6.0 ZIP into a new folder. Under
              Backup &amp; recovery, choose Migrate or restore a copy. Keep the converted QA Library
              and QA State together in a fresh, unopened copy of the program.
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
      </TabsContent>
      <TabsContent value="advanced">
        <h2 className="font-semibold">Transfer settings and set up USB access</h2>
        <p className="mt-3 text-sm text-muted-foreground">
          Use Import Settings.json here to load an exported settings file. Keep it outside the
          program folder. For reports and filing history, use Backup &amp; recovery. Saved passwords
          stay encrypted on this PC.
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
        <section className="rounded-lg border bg-card p-4 text-sm">
          {isDesktop ? (
            <>
              <h2 className="mb-1 font-medium">Carry the Windows program on a USB stick</h2>
              <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
                <li>Copy the entire extracted CT QA Manager program folder onto the USB stick.</li>
                <li>
                  On the Windows PC, open the copied folder and double-click{" "}
                  <b className="text-foreground">CT QA Manager.exe</b>.
                </li>
                <li>
                  Go to Folders → Import from folder and select the folder containing your scanner
                  PDFs.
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
      <TabsContent value="troubleshooting">
        <TroubleshootingGuide />
        <section className="rounded-lg border bg-card p-4">
          <h2 className="mb-1 font-medium">Get help with a problem</h2>
          <p className="mb-3 text-sm text-muted-foreground">
            One file includes scan totals, timing, error codes and activity counts. It leaves out
            PDFs, filenames, folder paths and detailed log messages.
          </p>
          <Button onClick={problemReport}>Download support file</Button>
        </section>
        <details className="rounded-lg border bg-card p-4">
          <summary className="cursor-pointer font-semibold">Detailed activity log</summary>
          <div className="mt-3">
            <LiveLogView tall />
          </div>
        </details>
      </TabsContent>
    </Tabs>
  );
}
