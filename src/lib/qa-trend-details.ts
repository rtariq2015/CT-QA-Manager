import {
  driftWatch,
  isOutOfLimit,
  trendEvidence,
  trendRange,
  type TrendCohort,
  type TrendWindow,
} from "./qa-data";

/** A timestamp tie does not establish which of several different values came last. */
export function trendDetails(cohort: TrendCohort | undefined, range: TrendWindow) {
  const points = cohort ? trendRange(cohort, range) : [];
  const last = points.at(-1);
  const conflictingLatest =
    !!last && points.some((p) => p.timestamp === last.timestamp && p.m.value !== last.m.value);
  return {
    points,
    evidence: cohort ? trendEvidence(cohort, points) : undefined,
    watch: cohort ? driftWatch(cohort, points) : undefined,
    chartPoints: points.map((p) => ({ ...p.m, date: p.r.date })),
    out: points.filter((p) => isOutOfLimit(p.m)),
    conflictingLatest,
    printedLimits: !!last && last.m.limitSource === "printed",
  };
}
