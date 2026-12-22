import type { ScannerUnit, Config, UnitConfig } from "./qa-settings";
import { isScheduledQaDay, addDays } from "./qa-data";

export function dailyDue(date: string, days: Config["days"], unit?: ScannerUnit) {
  if (unit?.dailyPlan?.excluded.includes(date)) return false;
  const mode =
    unit?.dailyHistory?.find((period) => date < period.before)?.mode ?? effectiveMode(unit, days);
  if (mode === "off") return false;
  if (mode === "weekends") return !isScheduledQaDay(date, "weekdays");
  return isScheduledQaDay(date, mode);
}
function effectiveMode(unit: ScannerUnit | undefined, days: Config["days"]) {
  const mode = unit?.dailyPlan?.mode;
  return !mode || mode === "default" ? days : mode;
}

export function preserveSchedules(previous: UnitConfig, next: UnitConfig, today: string) {
  return next.units.map((unit) => {
    const old = previous.units.find((u) => u.id === unit.id);
    if (!old) return unit;
    const mode = effectiveMode(old, previous.days);
    if (mode === effectiveMode(unit, next.days)) return unit;
    const history = old.dailyHistory ?? [];
    const cutoff = history.at(-1)?.before;
    if (cutoff && cutoff > today)
      throw Error("Check the computer date before changing this schedule.");
    if (cutoff === today) return { ...unit, dailyHistory: history };
    return { ...unit, dailyHistory: [...history, { before: today, mode }] };
  });
}

export function scheduledDates(
  month: string,
  today: string,
  days: Config["days"],
  unit?: ScannerUnit,
) {
  const dates = new Set<string>();
  for (let i = 0; i < 31; i++) {
    const date = addDays(month + "-01", i);
    if (date > today || !date.startsWith(month)) break;
    if (dailyDue(date, days, unit)) dates.add(date);
  }
  return dates;
}

/** Follow the calendar's first observed date. A flagged Daily is still received. */
export function missingDays(
  month: string,
  today: string,
  days: Config["days"],
  unit: ScannerUnit,
  reports: readonly import("./qa-data").Report[],
) {
  let first = today;
  const received = new Set<string>();
  for (const report of reports) {
    if (
      report.identity?.state !== "assigned" ||
      report.identity.unitId !== unit.id ||
      report.scanner !== unit.model
    )
      continue;
    if (report.date < first) first = report.date;
    if (report.type === "Daily") received.add(report.date);
  }
  const expected = [...scheduledDates(month, today, days, unit)].filter((date) => date >= first);
  return {
    first,
    expected: expected.length,
    missing: expected.filter((date) => !received.has(date)),
  };
}
