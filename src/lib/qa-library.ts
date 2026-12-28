import { strongestPrintedStatus } from "./qa-report-status";
import { effectiveIdentity, unitLabel } from "./qa-identity";
import type { Config } from "./qa-settings";
import { filingLabel } from "./qa-triage";

import { desktop } from "./qa-desktop";
import { ALL_SCANNERS, type Report, type ReportType } from "./qa-data";

const MONTHS = [
  "01-January",
  "02-February",
  "03-March",
  "04-April",
  "05-May",
  "06-June",
  "07-July",
  "08-August",
  "09-September",
  "10-October",
  "11-November",
  "12-December",
];
export const SCANNER_FOLDER = {
  xcite: "CT Xcite",
  flash: "CT Flash",
  edge: "CT Edge",
  drive: "MDP Building",
} as const;
const TYPE_FOLDER = { Daily: "Daily_QA", Monthly: "Monthly_QA", Other: "Other" } as const;

const NAME_TOKEN = { xcite: "EXCITE", flash: "FLASH", edge: "EDGE", drive: "DRIVE" } as const;
const TYPE_TOKEN = { Daily: "QA", Monthly: "MONTHLY_QA", Other: "OTHER_QA" } as const;

/** Readable name for saved copies, e.g. CT_EXCITE_QA_11-23-2026.pdf (scanner-generated names like serviceReport_<id>.pdf are unreadable). The original file is never renamed. */
export function tidyFileName(r: Report, withTime = false): string {
  const [y = "0000", m = "01", d = "01"] = r.date.split("-");
  const time = withTime ? `_${r.time.slice(0, 5).replace(":", "")}` : "";
  return `CT_${NAME_TOKEN[r.scanner]}_${TYPE_TOKEN[r.type]}_${m}-${d}-${y}${time}.pdf`;
}

/** Folder path + tidy name; adds the time when two reports would share a name. */
export function savedPaths(reports: Report[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const r of [...reports].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (out.has(r.id)) throw new Error("Duplicate report identity in export selection");
    let path = [...folderParts(r), tidyFileName(r)].join("/");
    if (used.has(path.toLowerCase())) path = [...folderParts(r), tidyFileName(r, true)].join("/");
    let n = 2;
    const base = path;
    while (used.has(path.toLowerCase())) path = base.replace(/\.pdf$/, `_${n++}.pdf`);
    if (
      path
        .split("/")
        .some((part) => !part || part === "." || part === ".." || /[\\:*?"<>|]|\p{Cc}/u.test(part))
    )
      throw new Error("Unsafe export path; no files were packaged");
    used.add(path.toLowerCase());
    out.set(r.id, path);
  }
  return out;
}

/** Archive layout mirrored from QA-Manger: Scanner / Year / Month / Report type. */
export function folderParts(r: Report): [string, string, string, string] {
  const scanner =
    r.identity?.state === "assigned" && r.identity.archiveRoot
      ? r.identity.archiveRoot
      : SCANNER_FOLDER[r.scanner];
  const [y = "0000", m = "01"] = r.date.split("-");
  return [scanner, y, MONTHS[Number(m) - 1] ?? m, TYPE_FOLDER[r.type]];
}

const archiveTypes: ReportType[] = ["Daily", "Monthly", "Other"];

export async function saveArchivedReport(
  report: Report,
  data?: Uint8Array,
  original?: Report,
  source?: string,
  _requireCatalog = true,
  binding?: import("./qa-identity").ImportBinding,
) {
  const bridge = desktop();
  if (!bridge || report.source !== "uploaded" || (!data && !report.originalUrl))
    return { saved: false };

  const relativePath = (type: ReportType) => {
    const filed = { ...report, type };
    return [...folderParts(filed), tidyFileName(filed)].join("/");
  };
  if (!data) {
    const pdf = await fetch(report.originalUrl!);
    if (!pdf.ok) throw new Error("Could not reopen the local PDF");
    data = new Uint8Array(await pdf.arrayBuffer());
  }
  const previous = archiveTypes.filter((type) => type !== report.type).map(relativePath);
  const result = await bridge.saveCopy(relativePath(report.type), data, previous, {
    reportId: report.id,
    ...(binding ? { binding } : {}),
    ...(original ? { report: original } : {}),
    ...(source ? { source } : {}),
  });
  if (!result.ok) throw new Error(result.error ?? "Could not update the QA Library");
  if (result.catalogError) throw new Error(result.catalogError);
  return { saved: !result.existed, originalUrl: result.originalUrl };
}

export interface TreeNode {
  name: string;
  count: number;
  notOk: number;
  children: Map<string, TreeNode>;
}

export function buildTree(reports: Report[]): TreeNode {
  const root: TreeNode = { name: "Library", count: 0, notOk: 0, children: new Map() };
  for (const r of reports) {
    let node = root;
    const bad = strongestPrintedStatus(r) === "NOT OK" ? 1 : 0;
    node.count++;
    node.notOk += bad;
    for (const p of folderParts(r)) {
      let next = node.children.get(p);
      if (!next) {
        next = { name: p, count: 0, notOk: 0, children: new Map() };
        node.children.set(p, next);
      }
      next.count++;
      next.notOk += bad;
      node = next;
    }
  }
  return root;
}

export const csvCell = (v: string | number) => {
  const raw = String(v);
  const s = typeof v === "string" && /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export interface ExportItem {
  reportId: string;
  fileName: string;
  unitId: string;
  identityState: string;
  path: string;
  state: "included" | "omitted" | "not-checked";
  reason: string;
  verification: string;
}
function listing(reports: Report[], config?: Config): ExportItem[] {
  if (config) reports = reports.map((r) => ({ ...r, identity: effectiveIdentity(r, config) }));
  const paths = savedPaths(reports);
  return reports.map((r) => ({
    reportId: r.id,
    fileName: r.fileName,
    unitId: r.identity?.state === "assigned" ? (r.identity.unitId ?? "") : "",
    identityState: r.identity?.state ?? "unassigned",
    path: paths.get(r.id)!,
    state: "not-checked",
    reason: "Metadata-only listing; PDF inclusion not checked",
    verification: "Not checked",
  }));
}

export function buildCsv(reports: Report[], config?: Config, inventory?: ExportItem[]): string {
  const head = [
    "Scanner",
    "Model",
    "Date",
    "Time",
    "File",
    "Original file",
    "Folder",
    "FilingDecision",
    "SuggestedType",
    "PrintedResultStatus",
    "FlaggedReadings",
    "ReportId",
    "PhysicalScanner",
    "UnitId",
    "IdentityState",
    "ExportPath",
    "SourceRelativePath",
    "PDFInclusion",
    "PDFReason",
    "PDFVerification",
    "ExtractionIncomplete",
    "PrintedReadings",
    "PrintedSections",
    "StrongestPrintedStatus",
  ];
  const items = new Map(
    (inventory ?? listing(reports, config)).map((item) => [item.reportId, item]),
  );
  const rows = reports.map((r) => {
    const item = items.get(r.id)!;
    const path = item.path;
    const s = ALL_SCANNERS.find((x) => x.id === r.scanner);
    return [
      s?.name ?? r.scanner,
      s?.model ?? "",
      r.date,
      r.time,
      path.split("/").at(-1)!,
      r.fileName,
      path.split("/").slice(0, -1).join("/"),
      filingLabel(r),
      r.suggested,
      r.printedStatus ?? "Not available",
      r.measurements.filter((m) => m.value < m.lower || m.value > m.upper).length,
      r.id,
      config ? unitLabel(r, config) : item.unitId || "Not matched to a scanner",
      item.unitId,
      item.identityState,
      path,
      r.importRelativePath ?? "",
      item.state,
      item.reason,
      item.verification,
      String(Boolean(r.extractionIncomplete)),
      JSON.stringify(r.measurements),
      JSON.stringify(r.printedSections ?? []),
      strongestPrintedStatus(r),
    ];
  });
  return [head, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

// Offline, script-free charts. Printed results are independent of filing and PDF inclusion.
function executiveSummary(reports: Report[]) {
  const statuses = reports.map(strongestPrintedStatus);
  const count = (status: string) => statuses.filter((result) => result === status).length;
  const ok = count("OK"),
    failed = count("NOT OK"),
    aborted = count("Aborted");
  const bar = (label: string, total: number, color: string) =>
    '<div class="bar"><span>' +
    esc(label) +
    '</span><div><i style="border-color:' +
    color +
    ";width:" +
    (100 * total) / Math.max(reports.length, 1) +
    '%"></i></div><b>' +
    total +
    "</b></div>";
  const types = ["Daily", "Monthly", "Other"]
    .map((type) => bar(type, reports.filter((r) => r.type === type).length, "#087b79"))
    .join("");
  return (
    '<section><h2>Manager summary</h2><div class="charts"><div><h3>Filing categories</h3>' +
    types +
    "</div><div><h3>Printed results</h3>" +
    bar("OK", ok, "#147357") +
    bar("NOT OK", failed, "#ac2840") +
    bar("Aborted", aborted, "#985300") +
    bar("Unavailable", reports.length - ok - failed - aborted, "#546679") +
    "</div></div><p>Incomplete extraction · " +
    reports.filter((r) => r.extractionIncomplete).length +
    " reports. Check the source PDFs. Counts cover this selection only. Printed NOT OK and Aborted sections take priority over an overall OK.</p></section>"
  );
}

export function buildSummaryHtml(
  reports: Report[],
  title: string,
  config?: Config,
  inventory?: ExportItem[],
): string {
  const items = new Map(
    (inventory ?? listing(reports, config)).map((item) => [item.reportId, item]),
  );
  const rows = reports
    .map((r) => {
      const item = items.get(r.id)!;
      return `<tr>${[config ? unitLabel(r, config) : item.unitId || "Not matched to a scanner", item.unitId, item.identityState, ALL_SCANNERS.find((s) => s.id === r.scanner)?.name ?? r.scanner, `${r.date} ${r.time}`, r.fileName, filingLabel(r), strongestPrintedStatus(r), r.printedStatus ?? "Not available", r.id, item.path, item.state, item.reason, item.verification, String(Boolean(r.extractionIncomplete))].map((value) => `<td>${esc(value)}</td>`).join("")}</tr>`;
    })
    .join("");
  const notOk = reports.filter((r) => strongestPrintedStatus(r) === "NOT OK").length;
  const included = inventory?.filter((i) => i.state === "included").length;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:14px system-ui;margin:24px;color:#18313e;overflow-wrap:anywhere}h1{font-size:22px}h2,h3{margin:6px 0}section{padding:14px;border:1px solid #a1b6bc;border-radius:8px;break-inside:avoid}.charts{display:grid;grid-template-columns:1fr 1fr;gap:32px}.bar{display:grid;grid-template-columns:108px 1fr 48px;gap:8px;align-items:center;margin:8px 0}.bar i{display:block;border-top:10px solid}.bar b{text-align:right}th{background:#e6f0f1}tr{break-inside:avoid}@page{size:landscape;margin:12mm}@media print{body{margin:0;font-size:10pt}table{table-layout:fixed;font-size:8pt}body th,body td{padding:3px}thead{display:table-header-group}}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:4px 8px;text-align:left}</style></head><body><h1>${esc(title)}</h1>${executiveSummary(reports)}<p>${reports.length} selected reports · ${notOk} with printed NOT OK. ${included === undefined ? "Metadata-only listing; PDF inclusion not checked." : `${included} PDFs included; ${reports.length - included} omitted.`} Filing labels are organisation only, not clinical sign-off. Structure checks are not clinical validation; absent stored digests cannot establish original byte identity.</p><table><thead><tr>${["Physical scanner", "Unit ID", "Identity state", "Model", "Date", "Original file", "Filing", "Strongest printed result", "Overall result", "Report ID", "Export path", "PDF inclusion", "Reason", "Verification", "Incomplete extraction"].map((value) => `<th>${value}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></body></html>`;
}

export function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  try {
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

/** ZIP with organised PDFs (when the original file is loaded locally) + CSV + HTML summary. */
export async function buildExportFiles(reports: Report[], title: string, config?: Config) {
  const { strToU8 } = await import("fflate");
  const { readExportPdf, ExportPdfError } = await import("./qa-export-pdf");
  const files: Record<string, Uint8Array> = Object.create(null);
  const inventory = listing(reports, config);
  for (const [index, r] of reports.entries()) {
    const item = inventory[index]!;
    try {
      const verified = await readExportPdf(r);
      files[item.path] = verified.bytes;
      item.state = "included";
      item.reason = "";
      item.verification = verified.verification;
    } catch (error) {
      item.state = "omitted";
      item.reason = error instanceof ExportPdfError ? error.reason : "invalid-pdf";
      item.verification = "Not verified; PDF omitted";
    }
  }
  const pdfs = inventory.filter((item) => item.state === "included").length,
    omitted = reports.length - pdfs;
  files["Report list.csv"] = strToU8(buildCsv(reports, config, inventory));
  files["Report Summary.html"] = strToU8(buildSummaryHtml(reports, title, config, inventory));
  files["Export inventory.json"] = strToU8(
    JSON.stringify(
      { version: 1, selected: reports.length, included: pdfs, omitted, items: inventory },
      null,
      2,
    ),
  );
  return { files, pdfs, omitted, inventory };
}

export interface Inspection {
  history: import("./qa-filings").Filing[];
  today: string;
}
export function inspectionTables(
  reports: Report[],
  inventory: ExportItem[],
  inspection: Inspection,
  config?: Config,
) {
  const table = (rows: (string | number)[][]) =>
    rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  const items = new Map(inventory.map((item) => [item.reportId, item]));
  const selected = new Map(reports.map((r) => [r.id, r]));
  const history = [
    ["Report ID", "Report date", "Action time (UTC)", "Previous filing", "Recorded filing"],
  ];
  for (const h of inspection.history) {
    const r = selected.get(h.id);
    if (!r) continue;
    history.push([r.id, r.date, new Date(h.at).toISOString(), h.previous ?? "", h.type]);
  }
  const groups = new Map<
    string,
    {
      name: string;
      id: string;
      month: string;
      count: number;
      pdfs: number;
      pending: number;
      daily: Set<string>;
      flagged: number;
    }
  >();
  for (const r of reports) {
    const item = items.get(r.id)!;
    const id = item.identityState === "assigned" ? item.unitId : "";
    const month = r.date.slice(0, 7);
    const key = JSON.stringify([id, month]);
    const row = groups.get(key) ?? {
      name: id && config ? unitLabel(r, config) : id || "Unassigned",
      id,
      month,
      count: 0,
      pdfs: 0,
      pending: 0,
      daily: new Set<string>(),
      flagged: 0,
    };
    row.count++;
    if (item.state === "included") row.pdfs++;
    if (r.needsReview) row.pending++;
    if (r.type === "Daily") row.daily.add(r.date);
    if (strongestPrintedStatus(r) === "NOT OK") row.flagged++;
    groups.set(key, row);
  }
  const summary: (string | number)[][] = [
    [
      "Scanner",
      "Unit ID",
      "Month",
      "Selected reports",
      "Verified PDFs",
      "Omitted PDFs",
      "Unique Daily dates",
      "Printed NOT OK",
      "Awaiting review",
    ],
  ];
  for (const row of groups.values())
    summary.push([
      row.name,
      row.id,
      row.month,
      row.count,
      row.pdfs,
      row.count - row.pdfs,
      row.daily.size,
      row.flagged,
      row.pending,
    ]);
  return {
    "Filing history.csv": table(history),
    "Package completeness.csv": table(summary),
    "Read me.txt": [
      "CT QA inspection package · " + inspection.today,
      "Only the selected reports are included. Coverage here describes the export, not the QA schedule.",
      "Check Export inventory.json for missing PDFs and reasons. Report list.csv links each report ID to its original filename and export path.",
      "Filing history includes available recorded actions for these reports. Free-text notes are omitted. Actions may predate the selected period or occur later.",
      "A filing decision is not clinical approval. Check the originals before use.",
    ].join("\r\n"),
  };
}
export async function buildZip(
  reports: Report[],
  title: string,
  config?: Config,
  inspection?: Inspection,
) {
  const { zipSync } = await import("fflate");
  const { files, ...outcome } = await buildExportFiles(reports, title, config);
  if (inspection) {
    const { strToU8 } = await import("fflate");
    for (const [name, text] of Object.entries(
      inspectionTables(reports, outcome.inventory, inspection, config),
    ))
      files[name] = strToU8(text);
  }
  return { zip: zipSync(files, { level: 0 }) as Uint8Array<ArrayBuffer>, ...outcome };
}

export interface ExportDirectory {
  getDirectoryHandle(name: string, options?: { create: boolean }): Promise<ExportDirectory>;
  getFileHandle(
    name: string,
    options?: { create: boolean },
  ): Promise<{
    getFile?(): Promise<{ size: number; arrayBuffer(): Promise<ArrayBuffer> }>;
    createWritable(): Promise<{
      write(blob: Blob): Promise<void>;
      close(): Promise<void>;
      abort?(): Promise<void>;
    }>;
  }>;
}

/** Fresh package directory; paths inside match the exact prepared inventory. */
export async function writeExportDirectory(
  root: ExportDirectory,
  files: Record<string, Uint8Array>,
): Promise<string> {
  let name = "CTQA-Export";
  for (let n = 2; ; n++) {
    try {
      await root.getDirectoryHandle(name);
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") break;
      throw error;
    }
    name = `CTQA-Export_${n}`;
  }
  const directory = await root.getDirectoryHandle(name, { create: true });
  try {
    const inventory = "Export inventory.json";
    const paths = Object.keys(files).filter((name) => name !== inventory);
    if (Object.hasOwn(files, inventory)) paths.push(inventory);
    for (const relative of paths) {
      const bytes = files[relative]!;
      const parts = relative.split("/"),
        file = parts.pop()!;
      let target = directory;
      for (const part of parts) target = await target.getDirectoryHandle(part, { create: true });
      const handle = await target.getFileHandle(file, { create: true });
      const writer = await handle.createWritable();
      try {
        await writer.write(new Blob([bytes as BlobPart]));
        await writer.close();
      } catch (error) {
        await writer.abort?.().catch(() => {});
        throw error;
      }
      // Native file handles support readback. Verify each closed file before
      // moving on to the next one, with the inventory written last.
      if (handle.getFile) {
        const saved = await handle.getFile();
        if (saved.size !== bytes.length) throw new Error("Incomplete write");
        const actual = new Uint8Array(await saved.arrayBuffer());
        if (actual.length !== bytes.length) throw new Error("Incomplete readback");
        for (let i = 0; i < actual.length; i++)
          if (actual[i] !== bytes[i]) throw new Error("Write verification failed");
      }
    }
  } catch {
    throw new Error(
      "Organized export failed; the new export folder may be partial. No complete copy was confirmed.",
    );
  }
  return name;
}
