import type { Report, ScannerId } from "./qa-data";
import type { Config } from "./qa-settings";
import { unitScope } from "./qa-identity";
export function unitFilter(value: unknown): string | undefined {
  return value === undefined
    ? undefined
    : typeof value === "string" && value.trim()
      ? value
      : "__invalid__";
}
/** Carry only an explicit scanner selection. Dates, review lanes and results belong to their page. */
export function scannerSearch(to: string, current: { unit?: unknown }) {
  switch (to) {
    case "/review":
    case "/reports":
    case "/monthly":
    case "/trends":
    case "/folders":
    case "/exports":
      return { unit: unitFilter(current.unit) };
    default:
      return {};
  }
}

/** The scanner a one-scanner page opens on when none is chosen: the first in Settings. */
export function defaultUnit(unit: string | undefined, config: Config): string | undefined {
  if (unit !== undefined) return unit;
  return config.units?.find((u) => u.model && !u.provisional && !u.retired)?.id;
}
/**
 * Two scanners can share a model, so a model is only a filter for reports with no scanner.
 * Everything else is chosen by physical scanner.
 */
export function modelFilter(unit: string | undefined, model: ScannerId | undefined) {
  return unit === "legacy" ? model : undefined;
}
/** How many reports each physical scanner has, for the scanner list. */
export function countByUnit(reports: Report[], config: Config): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const report of reports) {
    const unit = unitScope(report, config) ?? "legacy";
    counts[unit] = (counts[unit] ?? 0) + 1;
  }
  return counts;
}
const none: Report[] = [];
const scoped = new WeakMap<Report[], { config: Config; units: Map<string, Report[]> }>();

/** The same list is returned until the reports or settings change, so pages can reuse their work. */
export function reportsForUnit(
  reports: Report[],
  config: Config,
  unit: string | undefined,
  requireUnit = false,
): Report[] {
  if (!unit) return requireUnit ? none : reports;
  if (unit === "legacy" ? requireUnit : !config.units?.some((u) => u.id === unit)) return none;
  let known = scoped.get(reports);
  if (known?.config !== config) scoped.set(reports, (known = { config, units: new Map() }));
  let list = known.units.get(unit);
  if (!list) {
    const scope = unit === "legacy" ? undefined : unit;
    known.units.set(unit, (list = reports.filter((r) => unitScope(r, config) === scope)));
  }
  return list;
}
