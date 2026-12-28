import { beforeEach, describe, expect, it } from "vitest";
import { _reset, exportDiagnostic, exportText, getConnection, getLog, log, markFolderOpened, MAX_LINES, recordFolderCheck, redact } from "./qa-logger";
import { clearScanHistory, getScanHistory, startScan } from "./qa-scan-log";
import { PdfReadError } from "./qa-read-error";
import { parseSiemensPages } from "./qa-parser";

describe("activity log", () => {
  beforeEach(() => _reset());
  it("keeps only the last 2000 lines", () => {
    for (let i = 0; i < MAX_LINES + 5; i++) log("info", "app", `line ${i}`);
    expect(getLog()).toHaveLength(2000);
    expect(getLog()[0]?.message).toBe("line 5");
  });
  it("includes activity totals without detailed log text in the single support file", () => {
    log("error", "folder", "synthetic-private-folder");
    log("warning", "folder", "synthetic-private-file.pdf");
    const file = exportDiagnostic({ reports: 0, waitingInReview: 0, app: "desktop" });
    expect(file).not.toContain("synthetic-private");
    expect(JSON.parse(file).activity).toContainEqual({
      area: "folder", entries: 2, errors: 1, warnings: 1,
    });
  });
  it("never stores a password", () => {
    log("info", "settings", "login password=Hosp1tal!");
    expect(getLog()[0]?.message).not.toContain("Hosp1tal");
    expect(redact("pwd: abc")).toBe("pwd=[hidden]");
  });
  it("exports one readable line per event", () => {
    log("error", "file", "Could not read a.pdf");
    expect(exportText()).toContain("ERROR");
    expect(exportText()).toContain("Could not read a.pdf");
  });
  it("remembers each folder opened so its status can be shown", () => {
    markFolderOpened("EXCITE-ED", "local", 8);
    markFolderOpened("CT Edge", "network", 3);
    markFolderOpened("EXCITE-ED", "local", 12);
    const opened = getConnection().opened;
    expect(opened.map((o) => o.name)).toEqual(["EXCITE-ED", "CT Edge", "EXCITE-ED"]);
    expect(opened.at(-1)?.count).toBe(12); // Equal names do not prove equal folder identity.
    expect(getConnection().state).toBe("ready");
  });
});

describe("support diagnostics", () => {
  beforeEach(() => { _reset(); clearScanHistory(); });

  it("keeps network details out of portable records and private identifiers out of the support file", () => {
    const folder = { name:"private-label", path:"\\\\private-server\\private-share", kind:"network" as const, user:"private-user" };
    const error = {code:"network-login-failed",nativeCode:86};
    recordFolderCheck(folder,false,error);
    startScan("network", 100, 1, 0, "startup", folder).finish(0,error);
    const text = exportDiagnostic({reports:0,waitingInReview:0,app:"desktop"});
    expect(text).not.toContain("private-");
    expect(JSON.parse(text).scans[0]).toMatchObject({networkAccess:"shared-account",sourceError:error});
    expect(localStorage.getItem("qa-scan-history")).not.toContain("networkAccess");
    expect(localStorage.getItem("qa-folder-checks")).not.toContain("diagnostic");
    expect(JSON.stringify(getConnection().checks)).not.toContain("diagnostic");
    recordFolderCheck(folder,true);
    expect(Object.values(getConnection().checks)[0]?.diagnostic).toBeUndefined();
  });

  it("retains scan totals after detailed entries roll off and excludes raw messages", () => {
    const scan = startScan("network", 480, 2);
    const report = parseSiemensPages([
      { page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-02 07:49:14"] },
    ], "private-name.pdf", 1);
    scan.recordRead({ report, cached: false, readMs: 76, saved: true });
    scan.recordRead({ report, cached: true, readMs: 1, saved: false, archiveError: "private local path" });
    scan.recordFailure(new PdfReadError("scanner-unrecognized", "private error"));
    scan.finish(3);
    log("error", "file", "private-name.pdf");
    for (let i = 0; i < MAX_LINES; i++) log("info", "app", "private local path");

    const text = exportDiagnostic({ reports: 2, waitingInReview: 2, app: "desktop" });
    expect(text).not.toContain("private");
    expect(JSON.parse(text)).toMatchObject({
      schemaVersion: 2,
      scans: [{
        source: "network", configuredFolder: 2, sourceReadMs: 480, found: 3, read: 2,
        cached: 1, failed: 1, saved: 1, archiveFailed: 1, queuedForReview: 1, duplicateReads: 1,
        reportsByScanner: { drive: 2 }, readTimingMs: { median: 76, p95: 76 },
        readErrors: { "scanner-unrecognized": 1 }, reviewReasons: { "missing-printed-summary": 1 },
      }],
    });
  });

  it("retains the cause of a connection error even when no PDFs arrive", () => {
    startScan("network", 233).finish(0, { code: "credential-conflict", nativeCode: 1219 });
    expect(getScanHistory()[0]).toMatchObject({
      sourceReadMs: 233, found: 0, sourceError: { code: "credential-conflict", nativeCode: 1219 },
    });
  });
});

it("reports automatic folders and empty skips separately from QA exceptions", () => {
  clearScanHistory();
  const report = parseSiemensPages([
    { page: 1, lines: ["Product Name SOMATOM Drive", "2026-11-02 07:49:14"] },
    { page: 2, lines: ["1. Quality IEC Constancy MTF NOT OK........3"] },
  ], "example.pdf", 1);
  const scan = startScan("saved-catalog");
  scan.recordRead({ report: { ...report, type: "Monthly", autoFiled: true }, cached: false, readMs: 42, saved: true });
  scan.recordFailure(new PdfReadError("empty-pdf", "Empty file"));
  expect(scan.finish(2)).toMatchObject({
    read: 1, empty: 1, failed: 0, automaticallyFiled: { Monthly: 1 }, filedForReview: 1, queuedForReview: 1,
  });
  clearScanHistory();
});
