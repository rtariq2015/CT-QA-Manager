import {
  addDays,
  trendEvidence,
  type TrendWindow,
  type TrendCohort,
  type TrendPoint,
} from "./qa-data";

// Reference dates and baselines belong to each scanner. Compare only raw readings.
function method(p: TrendPoint) {
  const m = p.m;
  return JSON.stringify([
    p.r.scanner,
    p.r.program,
    m.metric,
    m.context,
    m.tube,
    m.mode,
    m.kv,
    m.slice,
    m.kernel,
    m.unit,
    m.referenceTest,
    m.lower,
    m.upper,
    m.limitSource,
  ]);
}

export function comparison(a: TrendCohort, b: TrendCohort, days: TrendWindow) {
  if (
    !a.comparable ||
    !b.comparable ||
    a.unitId === b.unitId ||
    a.metric !== b.metric ||
    a.scanner !== b.scanner
  )
    return;
  const first = a.points[0];
  if (!first || !b.points.length || method(first) !== method(b.points[0]!)) return;
  const end = typeof days === "number" ? a.points.at(-1)!.r.date : days.end;
  const start = typeof days === "number" ? addDays(end, 1 - days) : days.start;
  const series = [a, b].map((c) => c.points.filter((p) => p.r.date >= start && p.r.date <= end));
  if (!series.every((points, i) => trendEvidence(i ? b : a, points).sufficient)) return;
  const [left, right] = series as [TrendPoint[], TrendPoint[]];
  if (left[0]!.r.date > right.at(-1)!.r.date || right[0]!.r.date > left.at(-1)!.r.date) return;
  const ids = new Set(left.map((p) => p.r.id));
  const digests = new Set(left.map((p) => p.r.contentDigest).filter(Boolean));
  if (right.some((p) => ids.has(p.r.id) || (p.r.contentDigest && digests.has(p.r.contentDigest))))
    return;
  let low = first.m.lower,
    high = first.m.upper;
  for (const rows of series)
    for (const p of rows) {
      low = Math.min(low, p.m.value);
      high = Math.max(high, p.m.value);
    }
  return { left, right, start, end, low, high };
}
