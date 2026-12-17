import { describe, expect, it } from "vitest";
import { makeBackup, parseBackup } from "./qa-backup";
import { DEFAULT, normalizeConfig } from "./qa-settings";

describe("backup", () => {
  it("round-trips filing decisions and settings", () => {
    const b = makeBackup({ r1: "Monthly", r2: "Daily" }, DEFAULT, "2026-11-22");
    const back = parseBackup(JSON.stringify(b));
    expect(back.filings).toEqual({ r1: "Monthly", r2: "Daily" });
    expect(back.settings).toEqual(normalizeConfig(DEFAULT));
  });
  it("accepts filings-only backups and a valid empty folder list", () => {
    expect(parseBackup(JSON.stringify(makeBackup({ r1: "Daily" }, null))).settings).toBeNull();
    expect(
      parseBackup(JSON.stringify({ ...makeBackup({}, null), settings: undefined })).settings,
    ).toBeNull();
    const settings = { ...DEFAULT, sources: [] };
    expect(parseBackup(JSON.stringify(makeBackup({}, settings))).settings).toEqual(
      normalizeConfig(settings),
    );
  });
  it("rejects the whole backup when a scanner folder or schedule is invalid", () => {
    const backup = makeBackup({ r1: "Daily" }, DEFAULT);
    const invalidSources = { ...DEFAULT, sources: [DEFAULT.sources[0], null] };
    expect(() => parseBackup(JSON.stringify({ ...backup, settings: invalidSources }))).toThrow(
      /Invalid scanner folder/i,
    );
    expect(() =>
      parseBackup(JSON.stringify({ ...backup, settings: { ...DEFAULT, dueDay: 31 } })),
    ).toThrow(/Invalid QA schedule/i);
    expect(() => parseBackup(JSON.stringify({ ...backup, settings: [] }))).toThrow(
      /scanner folder list/i,
    );
  });
  it("accepts old scanner folders without a folder type and numeric sync minutes", () => {
    const settings = { ...DEFAULT, sources: [{ name: "Flash", path: "C:\\QA" }], sync: 30 };
    const backup = parseBackup(JSON.stringify({ ...makeBackup({}, null), settings }));
    expect(backup.settings).toEqual(
      normalizeConfig({
        ...settings,
        sources: [{ ...settings.sources[0], scanner: "flash" }],
        sync: "30",
      }),
    );
  });
  it("rejects invalid draft settings when creating a backup", () => {
    const settings = { ...DEFAULT, sources: [{ name: " ", path: "C:\\QA" }] };
    expect(() => makeBackup({ r1: "Daily" }, settings)).toThrow(/Invalid scanner folder/i);
  });
  it("rejects files that are not backups", () => {
    expect(() => parseBackup("{}")).toThrow();
    expect(() => parseBackup("not json")).toThrow();
  });
  it("rejects extra backup payloads instead of silently discarding them", () => {
    const b = makeBackup({ r42: "Monthly" }, null);
    expect(() => parseBackup(JSON.stringify({ ...b, pdfs: ["synthetic"] }))).toThrow(
      /unknown backup field/i,
    );
    expect(() => parseBackup(JSON.stringify({ ...b, password: "synthetic" }))).toThrow(
      /unknown backup field/i,
    );
  });
  it("rejects unknown filing types such as Approved", () => {
    expect(() =>
      parseBackup(JSON.stringify({ kind: "ctqa-backup", version: 1, filings: { r1: "Approved" } })),
    ).toThrow();
  });
});
