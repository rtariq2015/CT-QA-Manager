import { desktop } from "./qa-desktop";

export const displaySizes = [100, 110, 125, 150] as const;
const preference = "qa-display-percent";

export function readDisplaySize() {
  try {
    const saved = localStorage.getItem(preference);
    return displaySizes.find((n) => String(n) === saved) ?? 100;
  } catch {
    return 100;
  }
}

export function applyDisplaySize(percent: number) {
  const size = displaySizes.find((n) => n === percent);
  if (!size) return false;
  desktop()?.setDisplaySize?.(size);
  try {
    localStorage.setItem(preference, String(size));
    return true;
  } catch {
    return false;
  }
}
