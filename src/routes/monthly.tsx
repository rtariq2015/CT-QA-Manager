import { MoreOptions } from "@/components/qa/MoreOptions";
import { flushSync } from "react-dom";
import { periodSummary, recurringIssues } from "@/lib/qa-management";
import { AnnualSummary } from "@/components/qa/AnnualSummary";
import { desktop } from "@/lib/qa-desktop";
import { download } from "@/lib/qa-library";
import { toast } from "sonner";
import { reportReviewLane } from "@/lib/qa-triage";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { UnitFilter } from "@/components/qa/UnitFilter";
import { unitFilter, reportsForUnit, defaultUnit } from "@/lib/qa-unit-views";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertCircle, ChevronRight, CircleDashed, FileText } from "lucide-react";
import { useMemo, useState } from "react";
import { MONTHLY_CHECKLIST, scannerById } from "@/lib/qa-data";
import { useQa } from "@/lib/qa-store";
import { PageHeader, Pill, fmtDate } from "@/components/qa/ui";
import { cn } from "@/lib/utils";
import {
  MONTHLY_RESULTS,
  monthlyCoverage,
  monthlyResultAlert,
  monthlyWaiting,
} from "@/lib/qa-monthly-status";
import { QA_ALERTS, reportAlert } from "@/lib/qa-report-status";
import { monthFilter } from "@/lib/qa-route-filters";

type MonthlySearch = { unit?: string | undefined; month?: string | undefined };

export const Route = createFileRoute("/monthly")({
  validateSearch: (search): MonthlySearch => ({
    unit: unitFilter(search["unit"]),
    month: monthFilter(search["month"]),
  }),
  head: () => ({
    meta: [
      { title: "Monthly checklist — CT QA Manager" },
      {
        name: "description",
        content:
          "See which monthly constancy tests were found for each CT scanner and what is still missing.",
      },
      { property: "og:title", content: "Monthly checklist — CT QA Manager" },
      { property: "og:description", content: "Monthly constancy test coverage per scanner." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Monthly,
});

function monthOptions(today: string, reportMonths: string[]) {
  const out: string[] = [];
  const d = new Date(today.slice(0, 7) + "-01T00:00:00Z");
  for (let i = 0; i < 12; i++) {
    out.push(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() - 1);
  }
  return [...new Set([...out, ...reportMonths])].sort().reverse();
}

function Monthly() {
  const {
    reports: allReports,
    today,
    schedule,
    config,
    history = [],
    failedImports = [],
  } = useQa();
  const unit = defaultUnit(Route.useSearch().unit, config);
  const selectedUnit = config.units.find((u) => u.id === unit && u.model && !u.provisional);
  const scoped = reportsForUnit(allReports, config, selectedUnit?.id, true);
  const reports = useMemo(
    () => scoped.filter((report) => report.date <= today),
    [scoped, today],
  );
  const { month: monthPick } = Route.useSearch();
  const navigate = Route.useNavigate();
  // Without a chosen scanner there are no reports below, and the checklist is not shown.
  const scanner = selectedUnit?.model ?? "flash";
  const currentMonth = today.slice(0, 7);
  const months = useMemo(
    () => monthOptions(today, reports.map((r) => r.date.slice(0, 7))),
    [today, reports],
  );
  const month = monthPick && monthPick <= currentMonth ? monthPick : currentMonth;
  const availableMonths = months.includes(month) ? months : [...months, month].sort().reverse();

  const coverage = useMemo(
    () => monthlyCoverage(reports, scanner, month),
    [reports, scanner, month],
  );
  const { done, passed, missing, filed } = coverage;
  const items = useMemo(
    () =>
      [...coverage.items].sort((a, b) => {
        const rank = (item: typeof a) =>
          item.current ? MONTHLY_RESULTS[item.current.status].rank : 0;
        return rank(b) - rank(a);
      }),
    [coverage],
  );
  const exceptions = useMemo(
    () =>
      filed.flatMap((report) => {
        const alert = reportAlert(report);
        return alert ? [{ report, alert }] : [];
      }),
    [filed],
  );
  const monthlyReview = reports.filter(
    (r) =>
      r.scanner === scanner &&
      r.date.startsWith(month) &&
      r.needsReview &&
      (r.type === "Monthly" || r.suggested === "Monthly"),
  );
  const unfiled = monthlyReview.filter((r) => r.type !== "Monthly").length;
  const reviewLane = monthlyReview.some((r) => reportReviewLane(r) === "exceptions")
    ? "exceptions"
    : "filing";
  const awaiting = useMemo(
    () => new Set(unfiled ? monthlyWaiting(reports, scanner, month) : []),
    [unfiled, reports, scanner, month],
  );
  const noResult = missing.length - awaiting.size;

  const [department, setDepartment] = useState(false);
  const [saving, setSaving] = useState(false);
  async function savePdf() {
    const bridge = desktop();
    if (!bridge?.monthlyPdf) {
      printMonth(true);
      return;
    }
    flushSync(() => {
      setSaving(true);
      setDepartment(true);
    });
    try {
      const bytes = await bridge.monthlyPdf();
      download("CTQA-Department-" + month + ".pdf", new Uint8Array(bytes), "application/pdf");
    } catch {
      toast.error("PDF could not be prepared. Stay on Monthly and try Print department summary.");
    } finally {
      setSaving(false);
      setDepartment(false);
    }
  }
  const printMonth = (all: boolean) => {
    flushSync(() => setDepartment(all));
    try {
      window.print();
    } finally {
      setDepartment(false);
    }
  };
  const printUnits = department
    ? config.units.filter((u) => !u.retired && u.model && !u.provisional)
    : selectedUnit
      ? [selectedUnit]
      : [];
  const reviewed = new Set(history.map((entry) => entry.id));
  const summary = printUnits.map((physical) => {
    const s = scannerById(physical.model!);

    const mine = reportsForUnit(allReports, config, physical.id, true).filter(
      (r) => r.scanner === s.id && r.date.startsWith(month) && r.date <= today,
    );
    const row = periodSummary(mine, physical, month, today, schedule.days);
    return {
      s,
      physical,
      daysExpected: row.expected,
      days: row.received,
      cov: row.cov,
      waiting: row.waiting,
      alerts: row.alerts.map(
        (report) =>
          report.date + " (" + report.type + ", " + QA_ALERTS[reportAlert(report)!].label + ")",
      ),
      missingDates: row.missing,
      repeat: recurringIssues(mine),
      reviewedCount: mine.filter((r) => reviewed.has(r.id)).length,
    };
  });
  const monthName = new Date(month + "-01T00:00:00Z").toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  return (
    <div className="qa-page">
      <section className="qa-management hidden print:block">
        <div className="flex justify-between border-t-4 border-teal-700 py-3 text-xs font-bold uppercase tracking-widest">
          <span>CT QA Manager · Quality assurance</span>
          <span>Prepared {today}</span>
        </div>
        <h1 className="mb-4 text-2xl font-semibold">CT QA monthly summary · {monthName}</h1>
        {department && (
          <p className="mb-4">
            Department · {summary.length} active confirmed scanners · through{" "}
            {month === currentMonth ? today : "month end"} · Uses saved schedules through the
            reporting date. Daily counts include flagged reports. Check Review for unmatched reports
            and import issues. Current import issues across all dates · {failedImports.length}.
          </p>
        )}
        {department && (
          <table className="mb-6 w-full text-left text-sm tabular-nums">
            <caption className="mb-2 text-left font-bold">Department overview</caption>
            <thead>
              <tr className="border-b">
                <th>Scanner</th>
                <th>Daily days received / scheduled</th>
                <th>Monthly tests recorded</th>
                <th>Flagged reports</th>
                <th>Reports awaiting review</th>
              </tr>
            </thead>
            <tbody>
              {summary.map(({ physical, daysExpected, days, cov, waiting, alerts }) => (
                <tr key={physical.id} className="border-b break-inside-avoid">
                  <th className="py-2">{unitDisplayName(physical, config.units)}</th>
                  <td>{daysExpected.size ? days + " / " + daysExpected.size : "None scheduled"}</td>
                  <td>
                    {cov.done} / {MONTHLY_CHECKLIST.length}
                  </td>
                  <td>{alerts.length}</td>
                  <td>{waiting}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {summary.map(
          ({
            s,
            physical,
            daysExpected,
            days,
            cov,
            alerts,
            repeat,
            missingDates,
            reviewedCount,
            waiting,
          }) => (
            <div key={physical.id} className="mb-6 border-b pb-4">
              <h2 className="text-lg font-semibold">
                {unitDisplayName(physical, config.units)} · {physical.id} · {s.model}
              </h2>
              <p>
                Daily reports received: {days} of {daysExpected.size} scheduled days
              </p>
              <p>
                Monthly tests with results: {cov.done} of {MONTHLY_CHECKLIST.length}
                {cov.missing.length
                  ? ` (no result found: ${cov.missing.map((c) => c.label).join(", ")})`
                  : ""}
              </p>
              <p>
                Latest Monthly tests printed OK: {cov.passed} of {MONTHLY_CHECKLIST.length}
              </p>
              {cov.items
                .filter(({ current }) => current && monthlyResultAlert(current.status))
                .map(
                  ({ metric, label, current }) =>
                    current && (
                      <p key={metric}>
                        {label} · {MONTHLY_RESULTS[current.status].label} · {current.report.date}
                      </p>
                    ),
                )}
              <p>Missing scheduled Daily dates · {missingDates.join(", ") || "None"}</p>
              <p>
                Reports with recorded filing or acknowledgment activity · {reviewedCount} · Awaiting
                review · {waiting}
              </p>
              {repeat.map((g) => (
                <p key={g.label}>
                  Repeated flag · {g.label} · {g.count} reports
                </p>
              ))}
              <p>Report exception history: {alerts.length === 0 ? "none" : alerts.join(", ")}</p>
            </div>
          ),
        )}
        <p className="text-sm">
          Filing is not clinical sign-off. Review with the department physicist.
        </p>
      </section>
      <div className="print:hidden">
        <UnitFilter
          required
          value={unit}
          onChange={(unit) => void navigate({ search: (current) => ({ ...current, unit }) })}
        />
        <PageHeader eyebrow={`Due day ${schedule.dueDay}`} title="Monthly checklist">
          <select
            disabled={saving}
            value={month}
            onChange={(e) => {
              const next = e.target.value;
              void navigate({ search: (search) => ({ ...search, month: next }), replace: true });
            }}
            className="h-10 rounded-md border bg-card px-3"
            aria-label="Month"
          >
            {availableMonths.map((m) => (
              <option key={m} value={m}>
                {new Date(m + "-01T00:00:00Z").toLocaleDateString("en-US", {
                  month: "long",
                  year: "numeric",
                  timeZone: "UTC",
                })}
              </option>
            ))}
          </select>
        </PageHeader>
        <MoreOptions title="Print or save a monthly summary">
          <div className="flex flex-wrap gap-2">
            {" "}
            <button
              disabled={saving || !selectedUnit}
              onClick={() => printMonth(false)}
              className="no-print rounded-md border px-4 py-2 text-sm hover:bg-muted"
            >
              Print monthly summary
            </button>
            <button
              disabled={
                saving || !config.units.some((u) => !u.retired && u.model && !u.provisional)
              }
              onClick={() => printMonth(true)}
              className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
            >
              Print department summary
            </button>
            <button
              disabled={
                saving || !config.units.some((u) => !u.retired && u.model && !u.provisional)
              }
              onClick={() => void savePdf()}
              className="rounded-md border px-4 py-2 text-sm hover:bg-muted disabled:opacity-50"
            >
              {saving
                ? "Preparing PDF…"
                : desktop()?.monthlyPdf
                  ? "Download department PDF"
                  : "Save department PDF via Print"}
            </button>
          </div>
        </MoreOptions>
        {selectedUnit && (
          <AnnualSummary
            reports={reports}
            unit={selectedUnit}
            today={today}
            month={month}
            days={schedule.days}
          />
        )}
        {!selectedUnit ? (
          <p
            role="status"
            className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground"
          >
            {config.units.some((u) => u.id === unit)
              ? "Confirm this scanner's model in Settings to see its monthly checklist."
              : "Choose a scanner above to see its monthly checklist."}
          </p>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Link
                to="/reports"
                search={{ unit, month, view: "calendar" }}
                className="text-sm font-medium text-primary underline"
              >
                View this month in Reports
              </Link>
              <span className="text-sm text-muted-foreground">
                {done} of {items.length} tests recorded
              </span>
              <Pill tone={passed > 0 ? "ok" : "muted"}>{passed} latest OK</Pill>
              {coverage.exceptions > 0 && (
                <Pill tone="warn">
                  {coverage.exceptions} latest {coverage.exceptions === 1 ? "result" : "results"}{" "}
                  flagged
                </Pill>
              )}
              {noResult > 0 && <Pill tone="warn">{noResult} with no result found</Pill>}
            </div>
            <p className="mb-4 text-sm text-muted-foreground">
              Recorded tests include flagged results. Reference runs stay in history and don’t
              count as routine tests.{" "}
              {noResult > 0 && "“No result found” means no match was found. It does not mean the test failed."}
            </p>
            {monthlyReview.length > 0 && (
              <p className="mb-4 rounded-md border border-warn/50 bg-warn/15 px-4 py-3 text-sm">
                <Link
                  to="/review"
                  search={{ unit, month, lane: reviewLane }}
                  className="font-medium underline underline-offset-2"
                >
                  {monthlyReview.length} Monthly{" "}
                  {monthlyReview.length === 1 ? "report needs" : "reports need"} review
                </Link>
                {unfiled > 0 && (
                  <span className="text-muted-foreground"> · {unfiled} awaiting filing</span>
                )}
              </p>
            )}
            <h2 className="mb-2 text-sm font-medium text-muted-foreground">
              Latest Monthly results
            </h2>
            <ul aria-label="Latest Monthly results" className="divide-y rounded-lg border bg-card">
              {items.map((item) => {
                const current = item.current;
                const status = current && MONTHLY_RESULTS[current.status];
                const reference = !current?.reference
                  ? item.history.find((run) => run.reference)
                  : undefined;
                return (
                  <li key={item.metric} className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                      {current && monthlyResultAlert(current.status) ? (
                        <AlertCircle
                          className={cn(
                            "size-4",
                            status?.tone === "bad" ? "text-destructive" : "text-warn",
                          )}
                          aria-hidden
                        />
                      ) : current ? (
                        <FileText className="size-4 text-muted-foreground" aria-hidden />
                      ) : (
                        <CircleDashed className="size-4 text-muted-foreground" aria-hidden />
                      )}
                      <span className="min-w-36 flex-1 font-medium">{item.label}</span>
                      {current && status ? (
                        <>
                          <Pill
                            tone={
                              current.reference && current.status === "ok" ? "muted" : status.tone
                            }
                          >
                            {current.reference ? "Reference · " : reference ? "Routine · " : ""}
                            {status.label}
                          </Pill>
                          {current.outside > 0 && (
                            <span className="text-xs text-muted-foreground">
                              {current.outside} {current.outside === 1 ? "reading" : "readings"} out
                              of limit
                            </span>
                          )}
                          <Link
                            to="/reports"
                            search={{ unit, month, type: "Monthly" }}
                            state={{ qaReportId: current.report.id, qaReportPage: current.page }}
                            className="flex items-center gap-1 text-sm text-primary hover:underline"
                            aria-label={`Open ${item.label} report from ${fmtDate(current.report.date)} at ${current.report.time}`}
                          >
                            {fmtDate(current.report.date)}
                            {item.history.some((run) => run.report.date === current.report.date)
                              ? ` · ${current.report.time.slice(0, 5)}`
                              : ""}{" "}
                            <ChevronRight className="size-4" aria-hidden />
                          </Link>
                        </>
                      ) : awaiting.has(item.label) ? (
                        <Pill tone="warn">Awaiting filing</Pill>
                      ) : (
                        <Pill tone="muted">
                          {reference ? "No routine result" : "No result found"}
                        </Pill>
                      )}
                    </div>
                    {reference && (
                      <div
                        className="mt-2 flex flex-wrap items-center gap-2 pl-6"
                        aria-label="Latest reference result"
                      >
                        <Pill tone={MONTHLY_RESULTS[reference.status].tone}>
                          Reference · {MONTHLY_RESULTS[reference.status].label}
                        </Pill>
                        <Link
                          to="/reports"
                          search={{ unit, month, type: reference.report.type }}
                          state={{ qaReportId: reference.report.id, qaReportPage: reference.page }}
                          className="flex items-center gap-1 text-sm text-primary hover:underline"
                          aria-label={`Open ${item.label} reference from ${fmtDate(reference.report.date)} at ${reference.report.time}`}
                        >
                          {fmtDate(reference.report.date)} · {reference.report.time.slice(0, 5)}{" "}
                          <ChevronRight className="size-4" aria-hidden />
                        </Link>
                      </div>
                    )}
                    {item.history.length > 0 && (
                      <details className="mt-1 pl-6 text-xs text-muted-foreground">
                        <summary className="w-fit cursor-pointer hover:text-foreground">
                          Test history ({item.history.length})
                        </summary>
                        <ul className="mt-1 space-y-2 border-l pl-3">
                          {item.history.map((run) => (
                            <li
                              key={`${run.report.id}:${run.reference}`}
                              className="flex flex-wrap items-center gap-2 py-1"
                            >
                              <Pill tone={MONTHLY_RESULTS[run.status].tone}>
                                {run.reference ? "Reference · " : ""}
                                {MONTHLY_RESULTS[run.status].label}
                              </Pill>
                              <Link
                                to="/reports"
                                search={{ unit, month, type: run.report.type }}
                                state={{ qaReportId: run.report.id, qaReportPage: run.page }}
                                className="text-primary underline-offset-2 hover:underline"
                                aria-label={`Open ${item.label} history from ${fmtDate(run.report.date)} at ${run.report.time}`}
                              >
                                {fmtDate(run.report.date)} · {run.report.time.slice(0, 5)}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                );
              })}
            </ul>
            {exceptions.length > 0 && (
              <details className="mt-4 rounded-lg border bg-card px-4 py-3">
                <summary className="cursor-pointer text-sm font-medium">
                  Report history ({exceptions.length} with exceptions)
                </summary>
                <ul className="mt-2 divide-y">
                  {exceptions.map(({ report, alert }) => (
                    <li key={report.id} className="flex flex-wrap items-center gap-2 py-2">
                      <Pill tone={QA_ALERTS[alert].tone}>{QA_ALERTS[alert].label}</Pill>
                      <Link
                        to="/reports"
                        search={{ unit, month, type: "Monthly" }}
                        state={{ qaReportId: report.id }}
                        className="break-all text-sm text-primary hover:underline"
                      >
                        {fmtDate(report.date)} · {report.fileName}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </div>
  );
}
