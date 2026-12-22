import { useState, useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQa } from "@/lib/qa-store";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { missingDays } from "@/lib/qa-daily-plan";
import { desktop } from "@/lib/qa-desktop";
import { requestScannerRefresh } from "./settings/connection";

export function MissingReports({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      id="missing-daily"
      className="mt-4 rounded-lg border p-4 text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">Find missing Daily reports</summary>
      {open && <MissingMonth disabled={disabled} />}
    </details>
  );
}
function MissingMonth({ disabled }: { disabled: boolean }) {
  const { today, config, schedule, reports, failedImports } = useQa();
  const byUnit = useMemo(() => {
    const groups = new Map<string, typeof reports>();
    for (const report of reports) {
      const id = report.identity?.state === "assigned" ? report.identity.unitId : undefined;
      if (!id) continue;
      const list = groups.get(id) ?? [];
      list.push(report);
      groups.set(id, list);
    }
    return groups;
  }, [reports]);
  const current = today.slice(0, 7);
  const [month, setMonth] = useState(current);
  return (
    <>
      <div className="my-3 flex flex-wrap items-center gap-3">
        <label>
          Month{" "}
          <input
            className="rounded border bg-background p-1"
            type="month"
            max={current}
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </label>
        <button className="text-primary underline" onClick={() => setMonth(current)}>
          This month
        </button>
      </div>
      <p className="text-muted-foreground">
        Checks saved reports from each scanner’s first report through today. A flagged Daily still
        counts as received. Select a date to see what was saved that day. Recheck the folder before
        assuming a report is missing.
      </p>
      {!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > current ? (
        <p>Choose the current month or an earlier one.</p>
      ) : (
        config.units
          .filter((u) => u.model && !u.retired && !u.provisional)
          .map((u) => {
            const mine = byUnit.get(u.id) ?? [];
            const { first, expected, missing } = missingDays(month, today, schedule.days, u, mine);
            const issues = failedImports.filter((f) => f.binding?.unitId === u.id).length;
            const enabled = config.sources.some(
              (s) => s.unitId === u.id && s.enabled !== false && s.path.trim(),
            );
            return (
              <div key={u.id} className="mt-3 border-t pt-3">
                <div className="flex flex-wrap items-center gap-3">
                  <strong>{unitDisplayName(u, config.units)}</strong>
                  <span>
                    {first.slice(0, 7) > month
                      ? "Before available history"
                      : expected
                        ? missing.length + " missing of " + expected + " scheduled"
                        : "None scheduled"}
                  </span>
                  {issues > 0 && (
                    <Link
                      to="/review"
                      search={{ unit: u.id, lane: "failed" }}
                      className="text-destructive underline"
                    >
                      {issues} import issues
                    </Link>
                  )}
                  {desktop() &&
                    (enabled ? (
                      <button
                        className="text-primary underline disabled:opacity-50"
                        disabled={disabled}
                        onClick={() => requestScannerRefresh(u.id)}
                      >
                        Recheck folders
                      </button>
                    ) : (
                      <Link
                        to="/settings"
                        hash={"scanner-" + u.id}
                        className="text-primary underline"
                      >
                        Check folder settings
                      </Link>
                    ))}
                </div>
                {missing.length > 0 && (
                  <>
                    {!enabled && desktop() && (
                      <p>Choose an enabled report folder in Settings before rechecking.</p>
                    )}
                    {issues > 0 && (
                      <p>
                        Some files could not be imported. Check the import issues for this scanner.
                      </p>
                    )}
                    <p className="mt-1 text-muted-foreground">
                      If the PDF is absent, check the original folder and recheck after copying.
                      Review any reports filed under another category before changing their filing.
                    </p>
                    {mine.some((r) => missing.includes(r.date) && r.needsReview) && (
                      <Link
                        to="/review"
                        search={{ unit: u.id, month }}
                        className="text-primary underline"
                      >
                        Review pending reports for this month
                      </Link>
                    )}
                  </>
                )}
                {missing.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {missing.map((date) => (
                      <Link
                        key={date}
                        to="/reports"
                        search={{ unit: u.id, date, view: "list" }}
                        className="rounded border px-2 py-1 font-medium text-primary hover:underline"
                      >
                        {date}
                        {mine.some((r) => r.date === date && r.needsReview)
                          ? " · Review pending"
                          : mine.some((r) => r.date === date)
                            ? " · Other reports saved"
                            : " · No report saved"}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          })
      )}
    </>
  );
}
