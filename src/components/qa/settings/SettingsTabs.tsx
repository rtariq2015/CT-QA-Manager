import { useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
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
          <DriveBackup backupJson={() => JSON.stringify(makeBackup(qa.overrides, cfg), null, 2)} />
        )}
        {isDesktop && (
          <section className="mb-4 rounded-lg border bg-card p-4">
            <h2 className="mb-1 font-medium">Windows updates</h2>
            <p className="mb-3 text-sm text-muted-foreground">
              Close the app, extract the smaller Update ZIP, then open Apply-Update.cmd and select
              the program folder.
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
            Download recent scan totals, timings, and error codes for troubleshooting. The export
            omits PDF contents, filenames, and folder paths.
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
    </Tabs>
  );
}
