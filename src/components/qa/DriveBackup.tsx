import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { completedHere } from "@/lib/qa-activity";
import { desktop } from "@/lib/qa-desktop";

export function DriveBackup({ backupJson }: { backupJson: () => string }) {
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    void desktop()
      ?.backupDestination()
      .then(setFolder)
      .catch(() => setError("Could not load the saved destination."));
  }, []);

  async function run(action: "choose" | "disconnect" | "test" | "backup" | "recover") {
    const bridge = desktop();
    if (!bridge || busy) return;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      if (action === "recover") {
        const result = await bridge.recoverLibrary?.();
        if (result)
          setStatus(
            `Verified ${result.reports} reports in ${result.target}. Copy QA Library and QA State together into a fresh, unopened 6.0 program folder. Keep your current folder intact. Backup location — ${result.backup}`,
          );
      } else if (action === "choose") setFolder(await bridge.chooseBackupDestination());
      else if (action === "disconnect") {
        await bridge.disconnectBackupDestination();
        setFolder(null);
        setStatus("Destination disconnected.");
      } else {
        const file = await bridge.writeOffsiteBackup(
          action === "backup" ? backupJson() : undefined,
        );
        if (action === "backup") completedHere();
        setStatus(`Saved ${file}. If you chose Google Drive, check that syncing finishes.`);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Backup action failed.";
      const hint = /ENOSPC|disk full/i.test(message)
        ? "The destination is full. Choose a folder with more free space."
        : /CHANGED|MISMATCH/.test(message)
          ? "Verification failed. Keep your previous backup, wait for scanning to finish and try again."
          : /EACCES|EPERM/.test(message)
            ? "Choose a private folder you have permission to write to."
            : "";
      setError(hint || message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="mb-4 space-y-3 rounded-lg border bg-card p-4"
      aria-labelledby="drive-backup-title"
    >
      <h2 id="drive-backup-title" className="font-medium">
        Full library backup and recovery
      </h2>
      <p className="text-sm text-muted-foreground">
        Save reports, scanner settings, filing history and the Review Inbox to a private folder.
        Network logins stay on this computer.
      </p>
      <p className="text-sm">
        {folder
          ? "Choose Back up now to save a full copy to this folder."
          : "Choose a backup folder first, then select Back up now."}
      </p>
      {folder && (
        <p className="break-all text-sm">
          <strong className="font-medium">Destination</strong> {folder}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void run("choose")}>
          {folder ? "Change destination" : "Choose backup folder"}
        </Button>
        {folder && (
          <>
            <Button variant="outline" disabled={busy} onClick={() => void run("test")}>
              Write test file
            </Button>
            <Button disabled={busy} onClick={() => void run("backup")}>
              Back up now
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void run("disconnect")}>
              Disconnect
            </Button>
          </>
        )}
      </div>
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Working…
        </p>
      )}
      {status && (
        <p role="status" className="break-all text-sm">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {desktop()?.recoverLibrary && (
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm text-muted-foreground">
            To recover a separate copy, select a full 6.0 backup or a closed 5.9.15 program folder.
            Your current library stays open. Allow space for two copies when migrating.
          </p>
          <Button variant="outline" disabled={busy} onClick={() => void run("recover")}>
            Migrate or restore a copy
          </Button>
        </div>
      )}
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">Restore a full backup</summary>
        <p className="mt-2">
          Choose Migrate or restore a copy and select the complete backup folder. Wait for
          verification. Copy QA Library and QA State together from the recovered folder into a
          fresh, unopened 6.0 installation. Keep the original folder until you have checked the
          restored reports.
        </p>
      </details>
    </section>
  );
}
