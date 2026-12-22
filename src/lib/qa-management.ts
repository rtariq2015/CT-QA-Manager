import { isOutOfLimit, METRICS, type Report } from "./qa-data";
import { scheduledDates } from "./qa-daily-plan";
import { monthlyCoverage } from "./qa-monthly-status";
import { reportAlert } from "./qa-report-status";
import type { Config, ScannerUnit } from "./qa-settings";

// Count reports, not the number of times a section appears within one PDF.
// Call with a single physical scanner's assigned records.
export function recurringIssues(reports: Report[]) {
  const groups = new Map<string, { label: string; ids: Set<string>; latest: string }>();
  for (const r of reports) {
    const labels = new Set<string>();
    for (const s of r.printedSections ?? [])
      if (s.status === "NOT OK" || s.status === "Aborted") labels.add(s.label + " · " + s.status);
    if (!labels.size && (r.printedStatus === "NOT OK" || r.printedStatus === "Aborted"))
      labels.add("Report summary · " + r.printedStatus);
    for (const m of r.measurements)
      if (isOutOfLimit(m))
        labels.add(
          (METRICS.find((x) => x.id === m.metric)?.label ?? m.metric) + " · outside limits",
        );
    for (const label of labels) {
      const key = r.type + " · " + label;
      const group = groups.get(key) ?? { label: key, ids: new Set<string>(), latest: r.date };
      group.ids.add(r.id);
      if (r.date > group.latest) group.latest = r.date;
      groups.set(key, group);
    }
  }
  return [...groups.values()]
    .filter((g) => g.ids.size > 1)
    .map((g) => ({ label: g.label, count: g.ids.size, latest: g.latest }))
    .sort((a, b) => b.count - a.count || b.latest.localeCompare(a.latest));
}
export function periodSummary(
  mine: Report[],
  unit: ScannerUnit,
  month: string,
  today: string,
  days: Config["days"],
) {
  const expected = scheduledDates(month, today, days, unit);
  const daily = new Set(
    mine.filter((r) => r.type === "Daily" && expected.has(r.date)).map((r) => r.date),
  );
  const missing = [...expected].filter((d) => !daily.has(d));
  const cov = monthlyCoverage(mine, unit.model!, month);
  const alerts = mine.filter((r) => {
    const a = reportAlert(r);
    return a && a !== "review";
  });
  return {
    month,
    expected,
    received: daily.size,
    missing,
    cov,
    alerts,
    waiting: mine.filter((r) => r.needsReview).length,
  };
}

export function yearSummary(
  reports: Report[],
  unit: ScannerUnit,
  year: string,
  today: string,
  days: Config["days"],
) {
  const byMonth = new Map<string, Report[]>();
  const mine = reports.filter(
    (r) =>
      r.identity?.state === "assigned" &&
      r.identity.unitId === unit.id &&
      r.scanner === unit.model &&
      r.date.startsWith(year + "-") &&
      r.date <= today,
  );
  for (const r of mine) {
    const month = r.date.slice(0, 7);
    const list = byMonth.get(month) ?? [];
    list.push(r);
    byMonth.set(month, list);
  }
  const months = [];
  for (let i = 1; i <= 12; i++) {
    const month = year + "-" + String(i).padStart(2, "0");
    if (month > today.slice(0, 7)) break;
    months.push(periodSummary(byMonth.get(month) ?? [], unit, month, today, days));
  }
  return { months, issues: recurringIssues(mine) };
}
