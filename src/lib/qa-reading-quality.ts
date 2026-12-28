import { METRICS, isOutOfLimit, type Measurement, type MetricId, type Report } from "./qa-data";
import {
  XCITE_TABLE_LAYOUT_NOTE,
  isReferenceTest,
  normalizeTestLabel,
  monthlyTestNames,
} from "./qa-parser-validation";

// Only explicit summary names can establish a match. Water and air may also
// occur in contrast tables, so neither can establish a homogeneity match.
const tests: [RegExp, MetricId[]][] = [
  [/^noise$/i, ["noise"]],
  [/^homogeneity(?:\s*\/\s*water)?$/i, ["homogeneity"]],
  [monthlyTestNames.lightmarker, ["lightmarker"]],
  [monthlyTestNames.externalmarker, ["externalmarker"]],
  [monthlyTestNames.sagcor, ["sagcor"]],
  [monthlyTestNames.topogram, ["topogram"]],
  [monthlyTestNames.table, ["table"]],
  [monthlyTestNames.slice, ["slice"]],
  [monthlyTestNames.mtf50, ["mtf50", "mtf10"]],
  [monthlyTestNames.contrast, ["contrast"]],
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

function comparable(m: Measurement) {
  return (
    m.limitSource === "printed" &&
    METRICS.some((info) => info.id === m.metric && info.unit === m.unit) &&
    [m.value, m.lower, m.upper].every(Number.isFinite) &&
    m.lower <= m.upper
  );
}

// These columns are emitted together by the VB and VA40 readers. A different
// slice, tube or mode cannot provide a missing member of the same row.
const columns: Partial<Record<MetricId, string[]>> = {
  mtf50: ["mtf50", "mtf10"],
  contrast: ["water", "air", "contrast"],
  sagcor: ["Sagittal", "Coronal"],
  table: ["Continuous", "Stepwise"],
  homogeneity: ["3 o'clock", "6 o'clock", "9 o'clock", "12 o'clock"],
};
function measurementRow(m: Measurement, acrossPages = false) {
  const parts = m.context.split(" · ");
  const index = parts.findIndex((part) => columns[m.metric]?.includes(part));
  const member = index < 0 ? m.metric : parts.splice(index, 1)[0]!;
  const key = JSON.stringify([
    acrossPages ? null : m.page,
    m.tube,
    m.slice,
    m.kv,
    m.kernel,
    m.mode,
    m.referenceDate,
    parts,
  ]);
  return { member, key };
}
// VB repeats the centre water result in a second table. Keep both source
// pages, but only count the identical printed centre once for cross-checks.
function waterKey(m: Measurement) {
  return JSON.stringify([
    measurementRow(m, true).key,
    m.referenceTest,
    m.value,
    m.unit,
    m.lower,
    m.upper,
    m.baseline,
    m.limitSource,
  ]);
}

function completeColumns(primary: MetricId, readings: Measurement[], name: string, report: Report) {
  const jointWater = primary === "homogeneity" && /\/\s*water$/i.test(name);
  const required = jointWater ? [...columns.homogeneity!, "water"] : columns[primary];
  if (!required) return true;
  // Only the VA40 position reader checks that the slice heading continues
  // across pages and that the five printed positions are unique.
  const continued =
    primary === "homogeneity" &&
    !jointWater &&
    report.scanner === "xcite" &&
    !report.extractionIncomplete &&
    report.extractionNotes?.includes(XCITE_TABLE_LAYOUT_NOTE);
  const groups = new Map<string, { members: Set<string>; first: number; last: number }>();
  for (const m of readings) {
    if (primary === "homogeneity" && !jointWater && m.metric === "water") continue;
    const { member, key } = measurementRow(
      m,
      continued && m.slice !== undefined && m.baseline !== null,
    );
    if (!required.includes(member)) return false;
    const group = groups.get(key) ?? { members: new Set<string>(), first: m.page, last: m.page };
    group.first = Math.min(group.first, m.page);
    group.last = Math.max(group.last, m.page);
    if (group.members.has(member) || group.last - group.first > 1) return false;
    group.members.add(member);
    groups.set(key, group);
  }
  return [...groups.values()].every((group) =>
    required.every((member) => group.members.has(member)),
  );
}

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
  const auxiliary = new Map<(typeof rows)[number], Measurement[]>();
  const primaryRows = new Map<(typeof rows)[number], Set<string>>();
  for (const row of rows) {
    if (!row.metrics?.some((metric) => metric === "contrast" || metric === "homogeneity")) continue;
    primaryRows.set(
      row,
      new Set(
        readings
          .filter((m) => row.metrics?.includes(m.metric) && row.ref === m.referenceTest)
          .map((m) => measurementRow(m).key),
      ),
    );
  }
  const centers = new Set<string>();
  const detachedWater: Measurement[] = [];
  const primaryAcrossPages = new Map<(typeof rows)[number], Set<string>>();
  if (
    report.scanner === "xcite" &&
    !report.extractionIncomplete &&
    report.extractionNotes?.includes(XCITE_TABLE_LAYOUT_NOTE)
  ) {
    for (const row of primaryRows.keys()) {
      primaryAcrossPages.set(
        row,
        new Set(
          readings
            .filter((m) => row.metrics?.includes(m.metric) && row.ref === m.referenceTest)
            .map((m) => measurementRow(m, true).key),
        ),
      );
    }
  }
  for (const m of readings) {
    if (m.metric !== "water" && m.metric !== "air") continue;
    const owners = rows.filter(
      (row) =>
        row.ref === m.referenceTest &&
        (row.metrics?.includes("contrast") ||
          (m.metric === "water" && row.metrics?.includes("homogeneity"))),
    );
    const key = measurementRow(m).key;
    let candidates = owners.filter((row) => primaryRows.get(row)?.has(key));
    if (
      m.metric === "water" &&
      candidates.length === 0 &&
      comparable(m) &&
      m.slice !== undefined &&
      m.mode &&
      m.kv &&
      m.tube
    ) {
      // VA40 deduplicates repeated centre results during import. A printed
      // reference value belongs to a water table only if the entire acquisition
      // matches one homogeneity summary and no other possible test.
      if (primaryAcrossPages.size && Number.isFinite(m.baseline)) {
        const across = measurementRow(m, true).key;
        const possible = owners.filter((row) => primaryAcrossPages.get(row)?.has(across));
        if (possible.length === 1 && possible[0]?.metrics?.includes("homogeneity"))
          candidates = possible;
      }
      if (!candidates.length && owners.some((row) => row.metrics?.includes("homogeneity"))) {
        detachedWater.push(m);
        continue;
      }
    }
    if (candidates.length === 0 && owners.length === 1) candidates = owners;
    if (candidates.length !== 1) continue;
    const owner = candidates[0]!;
    if (
      m.metric === "water" &&
      owner.metrics?.includes("homogeneity") &&
      primaryRows.get(owner)?.has(key) &&
      comparable(m)
    )
      centers.add(waterKey(m));
    const values = auxiliary.get(owner) ?? [];
    values.push(m);
    auxiliary.set(owner, values);
  }
  for (const m of detachedWater) {
    if (centers.has(waterKey(m))) covered.add(m);
  }
  for (const current of rows) {
    const { section, name, metrics, ref } = current;
    const title = name + " · p. " + section.page;

    if (!metrics) {
      issues.add(title + " — printed " + section.status + " (summary only)");
      continue;
    }

    const related = readings.filter((m) => metrics.includes(m.metric) && m.referenceTest === ref);
    const valid = related.filter(comparable);
    const linked = [...related, ...(auxiliary.get(current) ?? [])];
    for (const m of linked) covered.add(m);
    const outside = linked.find((m) => comparable(m) && isOutOfLimit(m));
    const sameTest = rows.filter((row) => row.ref === ref && row.metrics === metrics);
    if (sameTest.some((s) => s.section.status !== section.status)) {
      issues.add(title + " — printed " + section.status + ", check each run");
      continue;
    }
    if (section.status === "OK" && outside) {
      conflict = true;
      issues.add(title + " — printed OK, outside printed limits on p. " + outside.page);
    } else if (section.status !== "OK") {
      issues.add(title + " — printed " + section.status);
    } else if (
      !metrics.every((metric) => valid.some((m) => m.metric === metric)) ||
      !linked.every(comparable) ||
      !completeColumns(metrics[0]!, linked, name, report)
    ) {
      issues.add(title + " — incomplete matching readings or limits");
    } else if (sameTest.length > 1) {
      issues.add(title + " — repeated test, check each run");
    } else {
      matched++;
      matches.push(
        title + " — readings on p. " + [...new Set(linked.map((m) => m.page))].join(", "),
      );
    }
  }
  for (const m of readings) {
    if (covered.has(m)) continue;
    issues.add("Reading on p. " + m.page + " could not be linked to a single printed test.");
    if (comparable(m) && isOutOfLimit(m) && report.printedStatus === "OK") {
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
    adverse:
      hasFailure ||
      hasAbort ||
      report.printedStatus === "NOT OK" ||
      report.printedStatus === "Aborted",
  };
}
