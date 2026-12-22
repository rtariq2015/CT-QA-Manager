import type { ScannerUnit, Config } from "./qa-settings";
import { isScheduledQaDay, addDays } from "./qa-data";

export function dailyDue(date: string, days: Config["days"], unit?: ScannerUnit) {
  const plan = unit?.dailyPlan;
  if (plan?.excluded.includes(date) || plan?.mode === "off") return false;
  if (plan?.mode === "weekends") return !isScheduledQaDay(date, "weekdays");
  return isScheduledQaDay(date, plan?.mode === "default" || !plan ? days : plan.mode);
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
