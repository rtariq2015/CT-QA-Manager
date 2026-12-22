import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { desktop } from "@/lib/qa-desktop";
import { backupDue, lastCompletion } from "@/lib/qa-activity";
import { HardDrive, ShieldCheck } from "lucide-react";
export function StorageSummary() {
  const [free, setFree] = useState<number | null>();
  const [backup, setBackup] = useState(0);
  const bridge = desktop();
  useEffect(() => {
    if (!bridge?.programSpace) return;
    let mounted = true;
    const check = async () => {
      const n = await bridge.programSpace!().catch(() => null);
      if (mounted) {
        setFree(n);
        setBackup(lastCompletion());
      }
    };
    void check();
    const timer = setInterval(check, 60000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [bridge]);
  if (free === undefined) return null;
  const low = free !== null && free < 1e9;
  if (!low && free !== null && !backupDue(backup)) return null;
  return (
    <div className="mt-4 grid gap-2 text-sm">
      {(low || free === null) && (
        <div className="flex items-start gap-2 rounded-lg border bg-card p-3">
          <HardDrive className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div>
            <strong>Program drive</strong> ·{" "}
            {free === null
              ? "Space unavailable"
              : free < 1e9
                ? Math.floor(free / 1e6) + " MB free"
                : (free / 1e9).toFixed(1) + " GB free"}
            {low && (
              <p className="font-medium text-destructive">
                {free !== null && free < 250000000
                  ? "Critical — less than 250 MB free."
                  : "Low space."}{" "}
                Free up room before importing more PDFs. Keep QA Library and QA State intact.
              </p>
            )}
          </div>
        </div>
      )}
      {backupDue(backup) && (
        <div className="flex items-start gap-2 rounded-lg border bg-card p-3">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div>
            <strong>Full backup</strong> ·{" "}
            {backup
              ? "Last verified here " + new Date(backup).toLocaleDateString()
              : "No verified backup recorded here"}
            <p className="font-medium text-foreground">
              {backup
                ? Math.floor((Date.now() - backup) / 86400000) +
                  " days since the last verified backup here. "
                : "Weekly reminder. "}
              <Link
                className="font-semibold text-primary underline"
                to="/settings"
                hash="backup-recovery"
              >
                Open Backup &amp; recovery
              </Link>{" "}
              and choose Back up now. Keep a copy on a separate drive.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
