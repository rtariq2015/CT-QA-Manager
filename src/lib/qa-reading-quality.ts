import { METRICS, isOutOfLimit, type MetricId, type Report } from "./qa-data";
import { isReferenceTest, normalizeTestLabel } from "./qa-parser-validation";

// Only explicit summary names can establish a match. Water and air may also
// occur in contrast tables, so neither can establish a homogeneity match.
const tests: [RegExp, MetricId[]][] = [
  [/^noise$/i, ["noise"]],
  [/^homogeneity(?:\s*\/\s*water)?$/i, ["homogeneity"]],
  [/^light\s*marker$/i, ["lightmarker"]],
  [/^external light(?:\s*marker|m\.)$/i, ["externalmarker"]],
  [/^(?:sagittal\/coronal|sag\.\/cor\.) light(?:\s*marker|m\.)$/i, ["sagcor"]],
  [/^topogram (?:position(?:ing)?|pos\.)$/i, ["topogram"]],
  [/^table position(?:ing)?$/i, ["table"]],
  [/^slice(?: thickness)?$/i, ["slice"]],
  [/^mtf(?: \(spatial resolution\))?$/i, ["mtf50", "mtf10"]],
  [/^contrast(?: scale)?$/i, ["contrast"]],
];

export const qualityLabels = {
  verified: {
    label: "Verified",
    tone: "ok",
    help: "Matched readings agree with the printed summary. This checks extraction only.",
  },
  partial: {
    label: "Partial",
    tone: "warn",
    help: "Some results could not be cross-checked. Compare the pages below with the PDF.",
  },
  discrepancy: {
    label: "Discrepancy",
    tone: "bad",
    help: "The printed results or measurements conflict. Check the original PDF before relying on this report.",
  },
  unreadable: {
    label: "Unreadable",
    tone: "muted",
    help: "No usable summary or readings. Open the original PDF for review.",
  },
} as const;

export function readingQuality(report: Report) {
  const sections = report.printedSections ?? [];
  const readings = report.measurements;
  const issues = new Set<string>();
  const covered = new Set<Report["measurements"][number]>();
  const rows = sections.map((section) => {
    const name = normalizeTestLabel(section.label);
    const metrics = tests.find(([pattern]) => pattern.test(name.replace(/^Reference /i, "")))?.[1];
    return { section, name, metrics, ref: isReferenceTest(name) };
  });
  let conflict = false;
  const matches: string[] = [];
  let matched = 0;
  const hasFailure = sections.some((s) => s.status === "NOT OK");
  const hasAbort = sections.some((s) => s.status === "Aborted");
  const expected = hasFailure
    ? "NOT OK"
    : hasAbort
      ? "Aborted"
      : sections.some((s) => s.status === "OK")
        ? "OK"
        : undefined;
  if (
    expected &&
    report.printedStatus &&
    report.printedStatus !== "Not available" &&
    report.printedStatus !== expected
  ) {
    conflict = true;
    issues.add("Overall result differs from the individual printed results.");
  }
  if (!expected || !report.printedStatus || report.printedStatus === "Not available")
    issues.add("No complete printed summary to compare.");
  if (report.extractionIncomplete) issues.add("The reader found incomplete data or limits.");
  for (const { section, name, metrics, ref } of rows) {
    const title = name + " · p. " + section.page;

    if (!metrics) {
      issues.add(title + " — summary only");
      continue;
    }

    const related = readings.filter((m) => metrics.includes(m.metric) && m.referenceTest === ref);
    const valid = related.filter(
      (m) =>
        m.limitSource === "printed" &&
        METRICS.some((info) => info.id === m.metric && info.unit === m.unit) &&
        [m.value, m.lower, m.upper].every(Number.isFinite) &&
        m.lower <= m.upper,
    );
    for (const m of valid) covered.add(m);
    const outside = valid.find(isOutOfLimit);
    const sameTest = rows.filter((row) => row.ref === ref && row.metrics === metrics);
    if (sameTest.some((s) => s.section.status !== section.status)) {
      issues.add(title + " — multiple printed results, check each run");
      continue;
    }
    if (section.status === "OK" && outside) {
      conflict = true;
      issues.add(title + " — printed OK, outside printed limits on p. " + outside.page);
    } else if (section.status !== "OK") {
      issues.add(title + " — printed " + section.status);
    } else if (
      !metrics.every((metric) => valid.some((m) => m.metric === metric)) ||
      related.length !== valid.length
    ) {
      issues.add(title + " — incomplete matching readings or limits");
    } else if (sameTest.length > 1) {
      issues.add(title + " — repeated test, check each run");
    } else {
      matched++;
      matches.push(
        title + " — readings on p. " + [...new Set(valid.map((m) => m.page))].join(", "),
      );
    }
  }
  for (const m of readings) {
    if (covered.has(m)) continue;
    // Water can be printed under either contrast or homogeneity. Only
    // associate an auxiliary value when exactly one section can own it.
    if (
      (m.metric === "water" || m.metric === "air") &&
      m.limitSource === "printed" &&
      METRICS.some((info) => info.id === m.metric && info.unit === m.unit) &&
      [m.value, m.lower, m.upper].every(Number.isFinite) &&
      m.lower <= m.upper
    ) {
      const candidates = rows.filter(
        (row) =>
          row.ref === m.referenceTest &&
          (row.metrics?.includes("contrast") ||
            (m.metric === "water" && row.metrics?.includes("homogeneity"))),
      );
      if (candidates.length === 1 && !isOutOfLimit(m)) continue;
    }
    issues.add("Some readings could not be linked to a single printed test.");
    if (isOutOfLimit(m) && report.printedStatus === "OK" && m.limitSource === "printed") {
      conflict = true;
      issues.add("Printed OK, outside printed limits on p. " + m.page);
    }
  }
  const unreadable =
    !readings.length &&
    !expected &&
    (!report.printedStatus || report.printedStatus === "Not available");
  const state = conflict
    ? "discrepancy"
    : unreadable
      ? "unreadable"
      : issues.size || !matched
        ? "partial"
        : "verified";
  return {
    state,
    ...qualityLabels[state],
    issues: [...issues],
    matched,
    total: sections.length,
    matches,
    conflict,
  };
}
