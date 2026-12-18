import { describe, expect, it } from "vitest";
import { triage, reviewReason, reviewReasonCode, reportReviewLane } from "./qa-triage";
import type { Report } from "./qa-data";

const base = { id: "x", scanner: "drive", date: "2026-11-20", time: "07:00", fileName: "a.pdf", sizeKb: 1, type: "Other", suggested: "Daily", confidence: "uncertain", needsReview: true, pages: 2, printedStatus: "OK",
  measurements: [{ metric: "noise", value: 4, lower: 3, upper: 5 }] } as unknown as Report;

describe("auto-filing", () => {
  it("files a clean Daily automatically", () => {
    const r = triage(base);
    expect(r.type).toBe("Daily"); expect(r.needsReview).toBe(false); expect(r.autoFiled).toBe(true);
  });
  it("keeps printed NOT OK in review", () => {
    const r = triage({ ...base, printedStatus: "NOT OK" });
    expect(r.needsReview).toBe(true); expect(r.printedStatus).toBe("NOT OK");
  });
  it("keeps Other-suggested reports in review", () => {
    expect(triage({ ...base, suggested: "Other" }).needsReview).toBe(true);
  });
  it("keeps reports without readings in review", () => {
    const r = triage({ ...base, measurements: [] });
    expect(r).toMatchObject({ type: "Other", needsReview: true });
    expect(r.autoFiled).toBeUndefined();
    expect(reviewReason(r)).toMatch(/measurements/i);
  });
  it("keeps reports with no printed result in review", () => {
    const r = triage({ ...base, printedStatus: "Not available" });
    expect(r).toMatchObject({ type: "Other", needsReview: true });
    expect(r.autoFiled).toBeUndefined();
    expect(reviewReason(r)).toMatch(/printed summary/i);
  });
  it("keeps reports with an incomplete supported measurement table in review", () => {
    const r = triage({ ...base, extractionIncomplete: true });
    expect(r.needsReview).toBe(true);
    expect(reviewReason(r)).toMatch(/Some measurements/i);
  });
  it("still reviews a readable non-routine report", () => {
    expect(reviewReason({ ...base, suggested: "Other" })).not.toBeNull();
  });
});

describe("non-routine reports without supported readings", () => {
  const acceptance = { ...base, suggested: "Other", program: "other", measurements: [] } as Report;
  it("files a completely read printed OK acceptance test as Other, out of the exceptions", () => {
    expect(reviewReasonCode(acceptance)).toBe("non-routine-report");
    expect(reportReviewLane(acceptance)).toBe("filing");
    expect(triage(acceptance)).toMatchObject({ type: "Other", needsReview: false, autoFiled: true });
  });
  it("keeps it an exception when it is incomplete, not OK or a routine report", () => {
    expect(reviewReasonCode({ ...acceptance, extractionIncomplete: true })).toBe("no-supported-readings");
    expect(reviewReasonCode({ ...acceptance, printedStatus: "NOT OK" })).toBe("printed-not-ok");
    expect(reviewReasonCode({ ...acceptance, printedStatus: "Not available" })).toBe("missing-printed-summary");
    expect(reviewReasonCode({ ...acceptance, suggested: "Monthly" })).toBe("no-supported-readings");
  });
});
