import { useEffect, useState, useSyncExternalStore } from "react";
import { refreshSchedule, subscribeSchedule } from "@/lib/qa-refresh-clock";

export function RefreshClock() {
  const schedule = useSyncExternalStore(subscribeSchedule, refreshSchedule, () => null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!schedule?.nextCheck) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [schedule]);
  if (!schedule) return null;
  const seconds = schedule.nextCheck ? Math.ceil((Date.parse(schedule.nextCheck) - now) / 1000) : 0;
  return (
    <span className="text-sm tabular-nums text-muted-foreground">
      {!schedule.nextCheck
        ? "Scheduled refresh off · Settings → General → Check folders"
        : seconds <= 0
          ? "Scheduled refresh due"
          : `Next scheduled check in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}
    </span>
  );
}
