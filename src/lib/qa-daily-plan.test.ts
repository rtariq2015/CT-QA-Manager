import { expect, it } from "vitest";
import { newUnit } from "./qa-identity";
import { normalizeConfig, DEFAULT, parseSettingsJson, buildSettingsJson } from "./qa-settings";
import { scheduledDates, dailyDue, preserveSchedules, missingDays } from "./qa-daily-plan";
import { newestFirst, type Report } from "./qa-data";
import { insertReport } from "./qa-report-insert";
it("keeps per-scanner exclusions across save and rejects invalid dates", () => {
  const unit = {
    ...newUnit("Synthetic", "drive"),
    dailyPlan: { mode: "weekends" as const, excluded: ["2026-12-06"] },
  };
  const cfg = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [unit],
    assignments: {},
    identifierMappings: [],
    sources: [],
  });
  const saved = parseSettingsJson(buildSettingsJson(cfg)).units[0]!;
  expect([...scheduledDates("2026-12", "2026-12-09", "every", saved)]).toEqual(["2026-12-05"]);
  expect(dailyDue("2026-12-06", "every")).toBe(true);
  expect(
    dailyDue("2026-12-05", "every", { ...unit, dailyPlan: { mode: "off", excluded: [] } }),
  ).toBe(false);
  expect(() =>
    normalizeConfig({
      ...cfg,
      units: [{ ...unit, dailyPlan: { mode: "every", excluded: ["2026-02-30"] } }],
    }),
  ).toThrow(/schedule/);
});
it("preserves stable order for repeat IDs, ties and initially unordered reports", () => {
  const row = (i: number) =>
    ({ id: String(i % 43), date: "2026-12-01", time: "0" + (i % 7) + ":00" }) as Report;
  let rows = [row(1), row(4), row(2)];
  for (let i = 3; i < 200; i++) {
    const report = row(i);
    const expected = [...rows.filter((r) => r.id !== report.id), report].sort(newestFirst);
    rows = insertReport(rows, report);
    expect(rows).toEqual(expected);
  }
});
it("keeps previous weekday rules through same-day edits, export and restore", () => {
  const u = newUnit("Synthetic", "drive");
  const cfg = normalizeConfig({
    ...DEFAULT,
    days: "weekdays",
    schemaVersion: 3,
    units: [u],
    assignments: {},
    identifierMappings: [],
    sources: [],
  });
  const next = { ...cfg, days: "every" as const };
  const saved = { ...next, units: preserveSchedules(cfg, next, "2026-12-06") };
  const units = preserveSchedules(
    saved,
    { ...saved, units: [{ ...saved.units[0]!, dailyPlan: { mode: "off", excluded: [] } }] },
    "2026-12-06",
  );
  const unit = parseSettingsJson(buildSettingsJson({ ...next, units })).units[0]!;
  expect(unit.dailyHistory).toEqual([{ before: "2026-12-06", mode: "weekdays" }]);
  expect([...scheduledDates("2026-12", "2026-12-10", "every", unit)]).toEqual([
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2026-12-04",
  ]);
  for (const before of ["2026-02-30", "2026-12-06", "2026-12-01"])
    expect(() =>
      normalizeConfig({
        ...next,
        units: [{ ...unit, dailyHistory: [...unit.dailyHistory!, { before, mode: "off" }] }],
      }),
    ).toThrow(/history/);
});
it("keeps flagged Daily reports and separates scanners of the same model", () => {
  const u = newUnit("Synthetic", "drive");
  const report = {
    scanner: u.model,
    date: "2026-12-03",
    identity: { state: "assigned", unitId: u.id },
    type: "Daily",
    needsReview: true,
  } as Report;
  expect(
    missingDays("2026-12", "2026-12-06", "weekdays", u, [
      report,
      { ...report, date: "2026-12-04", type: "Monthly" },
      { ...report, date: "2026-12-04", identity: { ...report.identity!, unitId: "other" } },
    ]),
  ).toEqual({ first: "2026-12-03", expected: 2, missing: ["2026-12-04"] });
});
