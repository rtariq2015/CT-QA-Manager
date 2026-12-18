import type { Report } from "./qa-data";

const REPEAT_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const at = (r: Report) => Date.parse(`${r.date}T${r.time}`);

/**
 * The first later report from the same scanner, within three days, in which every test printed
 * NOT OK here was printed OK. It is shown beside the NOT OK only as a hint: the printed NOT OK
 * stays in Review until someone checks it.
 */
export function laterPassingRepeat(report: Report, reports: readonly Report[]): Report | undefined {
  if (report.printedStatus !== "NOT OK") return undefined;
  const failed = new Set(
    (report.printedSections ?? []).filter((s) => s.status === "NOT OK").map((s) => s.label),
  );
  const start = at(report);
  if (!failed.size || !Number.isFinite(start)) return undefined;
  const unit = report.identity?.unitId;
  let best: Report | undefined;
  for (const other of reports) {
    if (other.id === report.id || other.scanner !== report.scanner) continue;
    if (other.identity?.unitId !== unit) continue;
    const time = at(other);
    if (!(time > start && time - start <= REPEAT_WINDOW_MS)) continue;
    const sections = other.printedSections ?? [];
    const passed = [...failed].every(
      (label) =>
        sections.some((s) => s.label === label && s.status === "OK") &&
        !sections.some((s) => s.label === label && s.status !== "OK"),
    );
    if (passed && (!best || time < at(best))) best = other;
  }
  return best;
}
