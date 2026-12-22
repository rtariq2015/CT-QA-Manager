import { useState, useMemo } from "react";
import type { Config, ScannerUnit } from "@/lib/qa-settings";
import { MONTHLY_CHECKLIST, type Report } from "@/lib/qa-data";
import { yearSummary } from "@/lib/qa-management";
import { Link } from "@tanstack/react-router";
export function AnnualSummary({
  reports,
  unit,
  today,
  month,
  days,
}: {
  reports: Report[];
  unit: ScannerUnit;
  today: string;
  month: string;
  days: Config["days"];
}) {
  const [open, setOpen] = useState(false);
  const year = month.slice(0, 4);
  const data = useMemo(
    () => (open ? yearSummary(reports, unit, year, today, days) : undefined),
    [reports, unit, year, today, days, open],
  );
  return (
    <details
      className="mb-4 rounded-lg border bg-card p-4 text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        Yearly summary &amp; recurring exceptions · {year}
      </summary>
      {data && (
        <>
          <p className="mt-3 text-muted-foreground">
            Select a month to see its checklist. Daily coverage counts scheduled days with a Daily
            report, including flagged reports. Schedules apply to the whole month through today,
            including dates before the first saved report.
          </p>
          <div className="overflow-x-auto">
            <table className="my-3 w-full text-left tabular-nums">
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Daily coverage</th>
                  <th>Monthly tests recorded</th>
                  <th>Flagged reports</th>
                  <th>Awaiting review</th>
                </tr>
              </thead>
              <tbody>
                {data.months.map((row) => (
                  <tr className="border-t" key={row.month}>
                    <th className="py-2">
                      <Link
                        className="text-primary underline"
                        to="/monthly"
                        search={{ unit: unit.id, month: row.month }}
                      >
                        {row.month}
                      </Link>
                    </th>
                    <td>
                      {row.expected.size
                        ? row.received +
                          " / " +
                          row.expected.size +
                          " (" +
                          Math.round((100 * row.received) / row.expected.size) +
                          "%)"
                        : "None scheduled"}
                    </td>
                    <td>
                      {row.cov.done} / {MONTHLY_CHECKLIST.length}
                    </td>
                    <td>{row.alerts.length}</td>
                    <td>{row.waiting}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <strong>Repeated flags</strong>
          <p className="text-muted-foreground">
            Counts distinct reports with the same flag in this year. A report can have several
            flags. These counts include previously reviewed reports.
          </p>
          {!data.issues.length ? (
            <p>No repeated flags in saved reports.</p>
          ) : (
            <ul className="divide-y">
              {data.issues.map((issue) => (
                <li key={issue.label} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{issue.label}</span>
                  <Link
                    className="text-primary underline"
                    to="/reports"
                    search={{ unit: unit.id, date: issue.latest, view: "list" }}
                  >
                    {issue.count} reports · Latest {issue.latest}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </details>
  );
}
