import type { PrintedProgram } from "./qa-filing-evidence";
import type { PrintedSection, PrintedStatus } from "./qa-parser";
import { validReportTimestamp } from "./qa-parser-validation";

export type ReportType = "Daily" | "Monthly" | "Other";
export type ScannerId = "xcite" | "flash" | "edge" | "drive";

export interface Scanner {
  id: ScannerId;
  name: string;
  model: string;
  location: string;
  software: string;
  kvs: number[];
}

export const ALL_SCANNERS: Scanner[] = [
  {
    id: "xcite",
    name: "X.cite",
    model: "SOMATOM X.cite",
    location: "CT Xcite",
    software: "syngo CT VA40A",
    kvs: [70, 80, 100, 120, 140],
  },
  {
    id: "flash",
    name: "Flash",
    model: "SOMATOM Definition Flash",
    location: "CT Flash",
    software: "syngo CT VB20",
    kvs: [80, 100, 120, 140],
  },
  {
    id: "edge",
    name: "Edge",
    model: "SOMATOM Definition Edge",
    location: "CT Edge",
    software: "syngo CT VB20",
    kvs: [80, 100, 120, 140],
  },
  {
    id: "drive",
    name: "Drive",
    model: "SOMATOM Drive",
    location: "MDP Building",
    software: "syngo CT VB30A_SP10",
    kvs: [80, 100, 120, 140],
  },
];

// Active fleet: all four scanners now have real reports (X.cite added with syngo CT VA40A).
export const SCANNERS: Scanner[] = ALL_SCANNERS;

export interface Measurement {
  metric: MetricId;
  context: string; // e.g. "120 kV", "12 o'clock", "Position 2"
  value: number;
  unit: string;
  lower: number;
  upper: number;
  baseline: number | null;
  tube?: "A" | "B";
  slice?: number;
  mode?: string;
  kv?: number;
  kernel?: string;
  referenceDate?: string;
  /** Whether the printed test heading identifies a reference run. Older readings may lack this detail. */
  referenceTest?: boolean;
  limitSource?: "printed";
  page: number;
}

export interface Report {
  identity?: import("./qa-identity").ReportIdentity;
  contentDigest?: string;
  importRelativePath?: string;
  contentVariantOf?: string[];
  id: string;
  scanner: ScannerId;
  date: string; // YYYY-MM-DD
  time: string;
  fileName: string;
  sizeKb: number;
  type: ReportType;
  suggested: ReportType;
  program?: PrintedProgram;
  parserRevision?: number;
  confidence: "certain" | "likely" | "uncertain";
  needsReview: boolean;
  autoFiled?: boolean;
  measurements: Measurement[];
  pages: number;
  source?: "uploaded";
  printedStatus?: PrintedStatus;
  printedSections?: PrintedSection[];
  software?: string;
  extractionNotes?: string[];
  extractionIncomplete?: boolean;
  originalUrl?: string;
}

export type MetricId =
  | "water"
  | "noise"
  | "homogeneity"
  | "slice"
  | "mtf50"
  | "mtf10"
  | "ctdi"
  | "lightmarker"
  | "externalmarker"
  | "sagcor"
  | "topogram"
  | "table"
  | "lowcontrast"
  | "contrast"
  | "air";

export interface MetricInfo {
  id: MetricId;
  label: string;
  unit: string;
  frequency: "Daily" | "Monthly";
  note: string;
  isNew?: boolean;
}

export const METRICS: MetricInfo[] = [
  {
    id: "water",
    label: "Water CT value",
    unit: "HU",
    frequency: "Daily",
    note: "Mean CT number of water, per kV",
  },
  {
    id: "noise",
    label: "Pixel noise",
    unit: "HU",
    frequency: "Daily",
    note: "Standard deviation in water, per kV",
  },
  {
    id: "homogeneity",
    label: "Homogeneity",
    unit: "HU",
    frequency: "Daily",
    note: "Edge minus centre at 12/3/6/9 o'clock",
    isNew: true,
  },
  {
    id: "slice",
    label: "Slice thickness",
    unit: "mm",
    frequency: "Monthly",
    note: "Measured FWHM",
  },
  {
    id: "mtf50",
    label: "MTF 50%",
    unit: "lp/cm",
    frequency: "Monthly",
    note: "Spatial resolution at 50% modulation",
    isNew: true,
  },
  {
    id: "mtf10",
    label: "MTF 10%",
    unit: "lp/cm",
    frequency: "Monthly",
    note: "Spatial resolution at 10% modulation",
    isNew: true,
  },
  {
    id: "ctdi",
    label: "CTDI Air",
    unit: "mGy/100mAs",
    frequency: "Monthly",
    note: "Dose free-in-air, per kV",
    isNew: true,
  },
  {
    id: "lightmarker",
    label: "Light marker",
    unit: "mm",
    frequency: "Monthly",
    note: "Laser vs. scan plane",
  },
  {
    id: "sagcor",
    label: "Sag/Cor light marker",
    unit: "mm",
    frequency: "Monthly",
    note: "Sagittal and coronal",
  },
  {
    id: "topogram",
    label: "Topogram position",
    unit: "mm",
    frequency: "Monthly",
    note: "Preview image positioning",
  },
  {
    id: "table",
    label: "Table position",
    unit: "mm",
    frequency: "Monthly",
    note: "Continuous / Stepwise, positions 1–4",
  },
  {
    id: "externalmarker",
    label: "External light marker",
    unit: "mm",
    frequency: "Monthly",
    note: "External laser vs. scan plane",
  },
  {
    id: "air",
    label: "CT air value",
    unit: "HU",
    frequency: "Monthly",
    note: "Air CT number in contrast-scale test",
  },
  {
    id: "contrast",
    label: "Contrast scale",
    unit: "1/HUcm",
    frequency: "Monthly",
    note: "Water/air attenuation contrast scale, not low-contrast object visibility",
  },
  {
    id: "lowcontrast",
    label: "Low contrast",
    unit: "mm",
    frequency: "Monthly",
    note: "Smallest visible object",
    isNew: true,
  },
];

export function addDays(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function localDate(when = new Date()): string {
  const year = when.getFullYear();
  const month = String(when.getMonth() + 1).padStart(2, "0");
  const day = String(when.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isScheduledQaDay(iso: string, days: "every" | "weekdays"): boolean {
  const day = new Date(iso + "T00:00:00Z").getUTCDay();
  return days === "every" || (day >= 1 && day <= 5);
}

export function isOutOfLimit(m: Pick<Measurement, "value" | "lower" | "upper">): boolean {
  return m.value < m.lower || m.value > m.upper;
}

/** Drift from baseline as a fraction of the half-width of the tolerance band (0 = on baseline, 1 = at the limit). */
export function driftRatio(m: Pick<Measurement, "value" | "lower" | "upper" | "baseline">): number {
  if (m.baseline === null) return 0;
  const half = (m.upper - m.lower) / 2;
  if (half <= 0) return 0;
  return Math.abs(m.value - m.baseline) / half;
}

export const scannerById = (id: ScannerId): Scanner => {
  const scanner = ALL_SCANNERS.find((s) => s.id === id);
  if (!scanner) throw new Error(`Unknown scanner: ${id}`);
  return scanner;
};

// Default monthly checklist (department-configurable in the real app).
export const MONTHLY_CHECKLIST: { metric: MetricId; label: string }[] = [
  { metric: "lightmarker", label: "Light marker" },
  { metric: "sagcor", label: "Sag/Cor light marker" },
  { metric: "topogram", label: "Topogram position" },
  { metric: "slice", label: "Slice thickness" },
  { metric: "mtf50", label: "MTF (spatial resolution)" },
  { metric: "table", label: "Table position" },

  { metric: "externalmarker", label: "External light marker" },
  { metric: "contrast", label: "Contrast scale" },
];
/** Derived only: never changes a report, its readings, identity or filing. */
export interface TrendPoint {
  r: Report;
  m: Measurement;
  ordinal: number;
  input: number;
  timestamp: string;
  eligible: boolean;
  alias: boolean;
}
export interface TrendCohort {
  id: string;
  episode: string;
  unitId: string;
  scanner: ScannerId;
  metric: MetricId;
  context: string;
  label: string;
  points: TrendPoint[];
  comparable: boolean;
  current: boolean;
}

const tuple = (values: unknown[]) => JSON.stringify(values);
const present = (value: string | undefined) => typeof value === "string" && !!value.trim();
/** Newest report first; the one order used for every saved list. */
export const newestFirst = (a: Report, b: Report) =>
  (b.date + b.time).localeCompare(a.date + a.time);
const timeKey = (r: Report) => `${r.date}T${r.time.length === 5 ? `${r.time}:00` : r.time}`;
const pointOrder = (a: TrendPoint, b: TrendPoint) =>
  a.timestamp.localeCompare(b.timestamp) ||
  a.r.id.localeCompare(b.r.id) ||
  a.ordinal - b.ordinal ||
  a.input - b.input;

interface Acquisition {
  base: string;
  full: string;
  label: string;
}
interface ReadingRow {
  m: Measurement;
  ordinal: number;
  acquisition: Acquisition;
  comparable: boolean;
}
// Reports are never edited in place, so each one is described once. Thousands of readings
// share a few acquisitions, so those descriptions are stored once as well.
const acquisitions = new Map<string, Acquisition>();
const readingRows = new WeakMap<
  Report,
  { unitId: string; scanner: ScannerId; rows: ReadingRow[] }
>();

function describeReadings(r: Report, unitId: string, scanner: ScannerId): ReadingRow[] {
  const known = readingRows.get(r);
  if (known?.unitId === unitId && known.scanner === scanner) return known.rows;
  const rows = r.measurements.map((m, ordinal): ReadingRow => {
    const base = tuple([
      unitId,
      scanner,
      r.program ?? null,
      m.metric,
      m.context,
      m.tube ?? null,
      m.mode ?? null,
      m.kv ?? null,
      m.slice ?? null,
      m.kernel ?? null,
      m.unit,
      m.referenceTest ?? null,
    ]);
    const full = tuple([
      base,
      m.referenceDate ?? null,
      m.baseline,
      m.lower,
      m.upper,
      m.limitSource ?? null,
    ]);
    const comparable =
      present(r.program) &&
      r.program !== "unknown" &&
      present(m.context) &&
      !/\bunknown\b/i.test(m.context) &&
      typeof m.referenceTest === "boolean" &&
      present(m.tube) &&
      present(m.mode) &&
      Number.isFinite(m.kv) &&
      Number.isFinite(m.slice) &&
      present(m.kernel) &&
      present(m.unit) &&
      present(m.referenceDate) &&
      validReportTimestamp(m.referenceDate!, "00:00") &&
      m.baseline !== null &&
      Number.isFinite(m.baseline) &&
      [m.value, m.lower, m.upper].every(Number.isFinite) &&
      m.lower < m.upper &&
      m.limitSource === "printed" &&
      Number.isSafeInteger(r.pages) &&
      Number.isSafeInteger(m.page) &&
      m.page > 0 &&
      m.page <= r.pages &&
      validReportTimestamp(r.date, r.time) &&
      !r.extractionIncomplete;
    let acquisition = acquisitions.get(full);
    if (!acquisition) {
      const label = [
        m.context || "Context unknown",
        m.referenceTest === true
          ? "Reference"
          : m.referenceTest === false
            ? "Routine"
            : "Attribution unknown",
        `program ${r.program ?? "unknown"}`,
        `tube ${m.tube ?? "unknown"}`,
        `mode ${m.mode ?? "unknown"}`,
        `${m.kv ?? "unknown"} kV`,
        `slice ${m.slice ?? "unknown"}`,
        `kernel ${m.kernel ?? "unknown"}`,
        `reference ${m.referenceDate ?? "unknown"}`,
        `baseline ${m.baseline ?? "unknown"}`,
        `band ${m.lower} … ${m.upper} ${m.unit}`,
        m.limitSource ?? "Limit provenance unknown",
      ].join(" · ");
      acquisition = { base, full, label };
      acquisitions.set(full, acquisition);
    }
    return { m, ordinal, acquisition, comparable };
  });
  readingRows.set(r, { unitId, scanner, rows });
  return rows;
}

const cohortOrder = (
  a: Pick<TrendCohort, "label" | "episode">,
  b: Pick<TrendCohort, "label" | "episode">,
) => a.label.localeCompare(b.label) || a.episode.localeCompare(b.episode);

/** Full acquisition tuple first; reference/band transitions are contiguous episodes, not joins. */
export function trendCohorts(
  reports: Report[],
  unitId: string,
  scanner: ScannerId,
  metric?: MetricId,
): TrendCohort[] {
  return buildCohorts(reports, unitId, scanner, (m) => !metric || m.metric === metric)
    .map(nameEpisode)
    .sort(cohortOrder);
}

/** Identifies a cohort by its first reading, so the same episode keeps its name as it grows. */
const nameEpisode = (cohort: Omit<TrendCohort, "episode">): TrendCohort => {
  const first = cohort.points[0]!;
  return {
    ...cohort,
    episode: tuple([
      first.timestamp,
      first.r.id,
      first.ordinal,
      cohort.comparable ? null : "unconnected",
    ]),
  };
};

function buildCohorts(
  reports: Report[],
  unitId: string,
  scanner: ScannerId,
  wanted: (m: Measurement) => boolean = () => true,
): Omit<TrendCohort, "episode">[] {
  if (!unitId) return [];
  const mine = reports.filter(
    (r) =>
      r.identity?.state === "assigned" && r.identity.unitId === unitId && r.scanner === scanner,
  );
  const ids = new Map<string, number>(),
    digests = new Map<string, number>();
  for (const r of mine) {
    ids.set(r.id, (ids.get(r.id) ?? 0) + 1);
    if (r.contentDigest) digests.set(r.contentDigest, (digests.get(r.contentDigest) ?? 0) + 1);
  }
  const streams = new Map<string, { p: TrendPoint; full: string; label: string }[]>();
  mine.forEach((r, input) => {
    const timestamp = timeKey(r);
    const alias =
      (ids.get(r.id) ?? 0) > 1 || (!!r.contentDigest && (digests.get(r.contentDigest) ?? 0) > 1);
    for (const { m, ordinal, acquisition, comparable } of describeReadings(r, unitId, scanner)) {
      if (!wanted(m)) continue;
      const { base, full, label } = acquisition;
      const p: TrendPoint = { r, m, ordinal, input, timestamp, eligible: comparable, alias };
      const stream = streams.get(base);
      if (stream) stream.push({ p, full, label });
      else streams.set(base, [{ p, full, label }]);
    }
  });
  const out: Omit<TrendCohort, "episode">[] = [];
  for (const stream of streams.values()) {
    stream.sort((a, b) => pointOrder(a.p, b.p));
    let active: Omit<TrendCohort, "episode"> | undefined;
    for (let i = 0; i < stream.length;) {
      const first = stream[i]!;
      let end = i + 1;
      while (stream[end]?.p.timestamp === first.p.timestamp) end++;
      const simultaneous = stream.slice(i, end);
      const ambiguous = new Set(simultaneous.map((x) => x.full)).size > 1;
      const batch = ambiguous
        ? simultaneous.sort((a, b) => a.full.localeCompare(b.full) || pointOrder(a.p, b.p))
        : simultaneous;
      for (const item of batch) {
        const connected = item.p.eligible && !ambiguous;
        if (
          !active ||
          active.id !== item.full ||
          active.comparable !== connected ||
          (!connected && active.points[0]?.r.id !== item.p.r.id)
        ) {
          if (active) active.current = false;
          active = {
            id: item.full,
            unitId,
            scanner,
            metric: item.p.m.metric,
            context: item.p.m.context,
            label: item.label,
            points: [],
            comparable: connected,
            current: true,
          };
          out.push(active);
        }
        active.points.push(item.p);
      }
      i += batch.length;
    }
  }
  return out;
}

export type TrendWindow = number | { start: string; end: string };
export function trendRange(cohort: TrendCohort, days: TrendWindow): TrendPoint[] {
  if (typeof days !== "number")
    return cohort.points.filter((p) => p.r.date >= days.start && p.r.date <= days.end);
  const dates = cohort.points.map((p) => p.r.date).filter((d) => validReportTimestamp(d, "00:00"));
  const newest = dates.sort().at(-1);
  if (!newest) return cohort.points;
  const since = addDays(newest, 1 - days);
  return cohort.points.filter(
    (p) => p.r.date >= since || !validReportTimestamp(p.r.date, p.r.time),
  );
}

/** No selected/averaged sample is invented when a report has unequal readings. */
export function trendEvidence(cohort: TrendCohort, points = cohort.points) {
  const perReport = new Map<string, TrendPoint[]>();
  for (const p of points) {
    const rows = perReport.get(p.r.id) ?? [];
    rows.push(p);
    perReport.set(p.r.id, rows);
  }
  const unambiguous =
    cohort.comparable &&
    points.every((p) => p.eligible && !p.alias) &&
    [...perReport.values()].every((rows) => new Set(rows.map((p) => p.m.value)).size === 1);
  const samples = [...perReport.values()].map((rows) => rows[0]!).sort(pointOrder);
  const successive = samples.every((p, i) => i === 0 || p.timestamp > samples[i - 1]!.timestamp);
  const sufficient = unambiguous && successive && samples.length >= 4;
  const recent = points.slice(-10);
  const offset =
    unambiguous && [...perReport.values()].every((rows) => rows.length === 1) && recent.length
      ? recent.reduce((sum, p) => sum + driftRatio(p.m), 0) / recent.length
      : undefined;
  return {
    reportCount: perReport.size,
    samples,
    sufficient,
    offset,
    contributors: offset === undefined ? 0 : recent.length,
  };
}

/** Descriptive pattern only. No inferred limits and no change to printed status. */
export function driftWatch(cohort: TrendCohort, points: TrendPoint[]) {
  const evidence = trendEvidence(cohort, points);
  if (!evidence.sufficient) return;
  const recent = evidence.samples.slice(-4);
  const first = recent[0]!.m,
    last = recent[3]!.m;
  if (
    recent.some(
      (p) =>
        isOutOfLimit(p.m) ||
        p.m.limitSource !== "printed" ||
        p.m.lower !== last.lower ||
        p.m.upper !== last.upper,
    )
  )
    return;
  const direction = last.value > first.value ? 1 : -1;
  if (!recent.every((p, i) => !i || direction * (p.m.value - recent[i - 1]!.m.value) > 0)) return;
  if (direction * (last.value - (last.lower + last.upper) / 2) <= 0) return;
  return {
    direction: direction > 0 ? "rising" : "falling",
    values: recent.map((p) => p.m.value),
    unit: last.unit,
    limit: direction > 0 ? last.upper : last.lower,
  };
}
export interface TrendWarning {
  scanner: ScannerId;
  metric: MetricId;
  label: string;
  context: string;
  cohort: string;
  episode: string;
  reportCount: number;
  direction: "rising" | "falling";
}

/** Same rising/falling rule, now four distinct unambiguous acquisitions in the current episode. */
export function trendWarnings(reports: Report[], scanner: ScannerId): TrendWarning[] {
  const units = new Set(
    reports
      .filter((r) => r.identity?.state === "assigned" && r.scanner === scanner)
      .map((r) => r.identity!.unitId)
      .filter((id): id is string => !!id),
  );
  const out: TrendWarning[] = [];
  for (const unit of units)
    for (const cohort of buildCohorts(reports, unit, scanner)
      .filter(({ current, comparable }) => current && comparable)
      .map(nameEpisode)
      .sort(cohortOrder)) {
      const evidence = trendEvidence(
        cohort,
        cohort.points.filter((p) => p.r.type === "Daily"),
      );
      if (!evidence.sufficient) continue;
      const last = evidence.samples.slice(-4).map((p) => p.m),
        end = last[3]!;
      if (isOutOfLimit(end)) continue;
      const up = last.every((m, i) => i === 0 || m.value > last[i - 1]!.value);
      const down = last.every((m, i) => i === 0 || m.value < last[i - 1]!.value);
      if (!(
        (up && end.value > (end.lower + end.upper) / 2) ||
        (down && end.value < (end.lower + end.upper) / 2)
      ))
        continue;
      out.push({
        scanner,
        metric: end.metric,
        label: METRICS.find((m) => m.id === end.metric)?.label ?? end.metric,
        context: cohort.label,
        cohort: cohort.id,
        episode: cohort.episode,
        reportCount: 4,
        direction: up ? "rising" : "falling",
      });
    }
  return out;
}
