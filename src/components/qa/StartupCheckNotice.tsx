import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useQa } from "@/lib/qa-store";
import { useStartupChecking } from "@/lib/qa-startup-check";

/** Says that the counts can still change while saved reports and scanner folders are checked. */
export function StartupCheckNotice({ delayMs = 1000 }: { delayMs?: number }) {
  const checking = useStartupChecking();
  // Each of these pauses reading and has its own alert, so the check would never finish.
  const { startupError, reloadRequired, filingError } = useQa();
  // A quick start should not flash the message.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!checking) return;
    const timer = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [checking, delayMs]);
  if (!checking || !shown || startupError || reloadRequired || filingError) return null;
  return (
    <p
      role="status"
      className="mb-4 flex items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      <Loader2
        className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none"
        aria-hidden
      />
      <span>
        <strong className="font-semibold">Checking your reports…</strong> The numbers can change
        until this finishes. This can take a few minutes after an update.
      </span>
    </p>
  );
}
