import { useMemo, useState } from "react";
import { useQa } from "@/lib/qa-store";
import { unitLabel } from "@/lib/qa-identity";
import { useLog } from "./LiveLog";
import { Button } from "@/components/ui/button";

export function FilingHistory() {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="mt-4 mb-4 w-full rounded-lg border bg-card text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer px-4 py-3 font-semibold">
        Filing and acknowledgment history
      </summary>
      {open && <HistoryRows />}
    </details>
  );
}

function HistoryRows() {
  const { history = [], reports, config } = useQa();
  const log = useLog();
  const [query, setQuery] = useState("");
  const [activity, setActivity] = useState(false);
  const [limit, setLimit] = useState(40);
  const rows = useMemo(() => {
    if (activity)
      return log
        .filter((e) => e.area === "filing")
        .reverse()
        .map((e) => ({ at: new Date(e.at), label: e.message, detail: "" }));
    const index = new Map(reports.map((r) => [r.id, r]));
    return history.map((h) => {
      const report = index.get(h.id);
      return {
        at: new Date(h.at),
        label:
          (h.previous ? h.previous + " → " : "Filed as ") +
          h.type +
          (h.batchId ? " · Group " + h.batchId : "") +
          (h.note ? " · Note: " + h.note : ""),
        detail: report
          ? [
              unitLabel(report, config),
              report.date,
              report.fileName,
              report.printedStatus ?? "Result unavailable",
              h.id,
            ].join(" · ")
          : h.id,
      };
    });
  }, [history, reports, config, activity, log]);
  const needle = query.trim().toLowerCase();
  const matches = rows.filter(
    (r) =>
      !needle ||
      [r.label, r.detail, r.at.toLocaleString()].join(" ").toLowerCase().includes(needle),
  );
  return (
    <div className="space-y-3 px-4 pb-4">
      <div className="flex flex-wrap gap-2">
        {["Saved decisions", "Recent actions"].map((label, i) => (
          <Button
            key={label}
            size="sm"
            aria-pressed={activity === !!i}
            variant={activity === !!i ? "default" : "outline"}
            onClick={() => {
              setActivity(!!i);
              setLimit(40);
            }}
          >
            {label}
          </Button>
        ))}
        <input
          type="search"
          aria-label="Search filing history"
          placeholder="Search history"
          className="min-w-0 flex-1 rounded-md border bg-background px-3 py-1"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(40);
          }}
        />
      </div>
      <p className="text-muted-foreground">
        All scanners ·{" "}
        {activity
          ? "Recent actions include new acknowledgments and undo events while the log retains them. Clearing the log removes these entries."
          : "Saved decisions exclude undone filings. See Recent actions for acknowledgment details recorded from version 6.1."}
      </p>
      <p role="status">{matches.length} matching entries</p>
      <ol className="max-h-72 divide-y overflow-auto">
        {matches.slice(0, limit).map((row, i) => (
          <li key={i} className="break-words py-2">
            <span className="mr-3 text-muted-foreground">{row.at.toLocaleString()}</span>
            <strong>{row.label}</strong>
            {row.detail && <p>{row.detail}</p>}
          </li>
        ))}
      </ol>
      {matches.length > limit && (
        <Button size="sm" variant="outline" onClick={() => setLimit(limit + 40)}>
          Show more history
        </Button>
      )}
    </div>
  );
}
