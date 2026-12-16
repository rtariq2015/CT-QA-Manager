import type { Report } from "./qa-data";
import type { Config } from "./qa-settings";
import { unitScope } from "./qa-identity";
export function unitFilter(value: unknown): string | undefined {
  return value === undefined
    ? undefined
    : typeof value === "string" && value.trim()
      ? value
      : "__invalid__";
}
export function reportsForUnit(
  reports: Report[],
  config: Config,
  unit: string | undefined,
  requireUnit = false,
): Report[] {
  if (!unit) return requireUnit ? [] : reports;
  if (unit === "legacy") return requireUnit ? [] : reports.filter((r) => !unitScope(r, config));
  if (!config.units?.some((u) => u.id === unit)) return [];
  return reports.filter((r) => unitScope(r, config) === unit);
}
