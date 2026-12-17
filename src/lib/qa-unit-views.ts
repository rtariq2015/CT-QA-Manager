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
/** A chosen physical scanner already has one model, so the model filter applies only without one. */
export function modelFilter(unit: string | undefined, model: ScannerId | undefined) {
  return unit && unit !== "legacy" ? undefined : model;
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
