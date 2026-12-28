type Band = [number, number];
type Header = { invalid: true } | { invalid: false; bands: Band[]; last: number };

const hu = String.raw`([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})`;
const separator = String.raw`\s*(?:…|\.\.\.)\s*`;
const huBands = new RegExp(`^${hu}${separator}${hu}\\s+${hu}${separator}${hu}$`);
const scaleBand = new RegExp(String.raw`^(0\.\d{7})${separator}(0\.\d{6,7})$`);
const waterAndScale = new RegExp(`^Tolerance: (${hu}${separator}${hu}) (.+)$`);
const airBand = new RegExp(`^${hu}${separator}${hu}$`);
const number = (value: string) => Number(value.replaceAll(",", ""));

/** VA40 can extract the contrast column above the other two columns, with
 * the final decimal digit below both HU bands. Never fill in a missing digit. */
export function va40ContrastHeader(lines: string[], index: number): Header | undefined {
  if (lines[index] !== "Contrast Scale") return;
  const columns = lines[index + 1] ?? "";
  if (columns.includes("Contrast Scale")) return;
  if (!/^Slice (?:Water|CT Air)\b/.test(columns) && lines[index + 2] !== "[1/HUcm]") return;
  if (
    columns !== "Slice Water [HU] CT Air [HU] Status" ||
    lines[index + 2] !== "[1/HUcm]" ||
    lines[index + 3] !== "Tolerance:"
  )
    return { invalid: true };

  let scaleLine = lines[index + 5] ?? "";
  let huLine = lines[index + 6] ?? "";
  if (lines[index + 4] === "Tolerance:") {
    // Some pages put water and contrast together, leaving air on its own.
    const combined = waterAndScale.exec(scaleLine);
    if (!combined || !airBand.test(huLine)) return { invalid: true };
    huLine = `${combined[1]} ${huLine}`;
    scaleLine = combined[4]!;
  } else if (lines[index + 4] !== "Tolerance: Tolerance:") {
    return { invalid: true };
  }
  const scale = scaleBand.exec(scaleLine);
  const huMatch = huBands.exec(huLine);
  if (!scale || !huMatch) return { invalid: true };
  let last = index + 6;
  let upper = scale[2]!;
  if (upper.length === scale[1]!.length - 1) {
    const digit = lines[last + 1] ?? "";
    if (!/^\d$/.test(digit)) return { invalid: true };
    upper += digit;
    last++;
  }
  // A detached slice number, footer or extra band makes the boundary ambiguous.
  if (!/^[1-9]\d*\s+[+-]?\d/.test(lines[last + 1] ?? "")) return { invalid: true };

  const water: Band = [number(huMatch[1]!), number(huMatch[2]!)];
  const air: Band = [number(huMatch[3]!), number(huMatch[4]!)];
  const contrast: Band = [number(scale[1]!), number(upper)];
  const bands = [water, air, contrast];
  if (
    air[1] >= water[0] ||
    bands.some(([lo, hi]) => !Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi)
  )
    return { invalid: true };
  return { invalid: false, bands, last };
}
