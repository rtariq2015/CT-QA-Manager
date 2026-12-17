import type { ScannerUnit } from "./qa-settings";
/** Current display metadata never changes a physical key or saved path. */
export function unitDisplayName(unit: ScannerUnit, units: ScannerUnit[]): string {
  const base = unit.location ? `${unit.name} · ${unit.location}` : unit.name;
  const same = units.filter(
    (other) => other.name === unit.name && (other.location ?? "") === (unit.location ?? ""),
  );
  if (same.length < 2) return base;
  if (unit.serial && same.filter((other) => other.serial === unit.serial).length === 1)
    return `${base} (Serial ${unit.serial})`;
  let length = 8;
  while (
    length < unit.id.length &&
    same.some((other) => other.id !== unit.id && other.id.slice(-length) === unit.id.slice(-length))
  )
    length += 4;
  return `${base} (${unit.id.slice(-length)})`;
}
