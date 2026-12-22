import type { ScannerId } from "./qa-data";
import type { ScannerUnit } from "./qa-settings";

export const scanColor: Record<ScannerId, string> = {
  flash: "#d9473b",
  drive: "#af46be",
  edge: "#128761",
  xcite: "#336dcc",
};
export const swatches = {
  Red: scanColor.flash,
  Purple: scanColor.drive,
  Green: scanColor.edge,
  Blue: scanColor.xcite,
  Orange: "#ec7914",
  Gold: "#d4a10a",
  Pink: "#e05498",
  Cyan: "#009ebc",
  Indigo: "#6351cc",
  Olive: "#819628",
  Brown: "#99542c",
  Slate: "#60778e",
};
const extras = Object.values(swatches).slice(4);

// Keep the model colors available for their first scanner, regardless of add order.
// Saved colors, including retired scanners, always take precedence.
export function scannerColors(units: readonly ScannerUnit[]) {
  const colors = new Map<string, string>();
  const used = new Set<string>();
  for (const u of units) {
    if (!u.color) continue;
    const color = u.color.toLowerCase();
    if (!used.has(color)) {
      colors.set(u.id, color);
      used.add(color);
    }
  }
  let n = 0;
  for (const u of units) {
    if (colors.has(u.id)) continue;
    const preferred = u.model && scanColor[u.model];
    let color = preferred && !used.has(preferred) ? preferred : extras.find((c) => !used.has(c));
    while (!color) {
      // A full cycle of distinct RGB values after the named palette.
      const next = "#" + ((++n * 0x9e3779) % 0x1000000).toString(16).padStart(6, "0");
      if (!used.has(next) && !Object.values(scanColor).includes(next)) color = next;
    }
    used.add(color);
    colors.set(u.id, color);
  }
  return colors;
}

export function withScannerColors(units: readonly ScannerUnit[]) {
  const colors = scannerColors(units);
  return units.map((u) => ({ ...u, color: colors.get(u.id)! }));
}

export function scannerColor(
  units: readonly ScannerUnit[],
  id: string | undefined,
  model: ScannerId,
) {
  if (!id) return scanColor[model];
  const unit = units.find((u) => u.id === id);
  return unit?.color ?? scannerColors(units).get(id) ?? scanColor[model];
}
