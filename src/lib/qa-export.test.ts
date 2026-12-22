import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import {
  buildCsv,
  buildSummaryHtml,
  buildZip,
  buildExportFiles,
  writeExportDirectory,
  savedPaths,
  download,
  type ExportDirectory,
} from "./qa-library";
import { buildUsbPackage, usbFiles } from "./qa-portable";
import { DEFAULT, normalizeConfig } from "./qa-settings";
import { newUnit } from "./qa-identity";
import type { Report } from "./qa-data";
import { syntheticPdf, syntheticXrefStreamPdf } from "@/test/synthetic-pdf";
// Installed PDF.js compatibility shims for Node's missing Uint8Array.toHex.
// The application still uses its existing browser build; no parser API is mocked.
import "pdfjs-dist/legacy/build/pdf.mjs";

// Resolve the installed local worker for Node, without mocking PDF.js/parsing.
vi.mock("./qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
afterEach(() => vi.unstubAllGlobals());
const digest = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const r = (id: string, extra: Partial<Report> = {}): Report => ({
  id,
  scanner: "xcite",
  date: "2026-12-15",
  time: "07:00:00",
  fileName: "same.pdf",
  sizeKb: 1,
  type: "Daily",
  suggested: "Daily",
  confidence: "certain",
  needsReview: true,
  printedStatus: "NOT OK",
  extractionIncomplete: true,
  measurements: [
    {
      metric: "water",
      context: "Synthetic printed context",
      value: -5,
      lower: -4,
      upper: 4,
      unit: "HU",
      baseline: -1,
      page: 1,
      tube: "A",
      slice: 1,
      mode: "Body",
      kernel: "Synthetic",
      kv: 100,
      limitSource: "printed",
    },
  ],
  pages: 1,
  originalUrl: `blob:synthetic-${id}`,
  ...extra,
});
function csvRows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]!;
    if (c === '"') {
      if (quoted && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((c === "\r" || c === "\n") && !quoted) {
      if (c === "\r" && csv[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}
it("omits HTTP errors, empty/HTML/damaged/header-only PDFs, missing originals and digest mismatches with accurate inventory", async () => {
  const good = syntheticPdf(),
    other = syntheticPdf("SYNTHETIC DIFFERENT BYTES");
  const missing = r("missing");
  delete missing.originalUrl;
  const reports = [
    r("good", { contentDigest: digest(good) }),
    r("http"),
    r("empty"),
    r("html"),
    r("damaged"),
    r("header"),
    r("mismatch", { contentDigest: digest(good) }),
    missing,
  ];
  const bodies = new Map([
    ["good", new Response(good)],
    ["http", new Response(good, { status: 404 })],
    ["empty", new Response(new Uint8Array())],
    [
      "html",
      new Response("<html>SYNTHETIC error</html>", { headers: { "Content-Type": "text/html" } }),
    ],
    ["damaged", new Response("%PDF-1.4\nSYNTHETIC BROKEN OBJECTS\n%%EOF\n")],
    ["header", new Response("%PDF-1.4\n")],
    ["mismatch", new Response(other)],
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => bodies.get(url.replace("blob:synthetic-", ""))!),
  );
  const before = JSON.stringify(reports),
    result = await buildZip(reports, "Synthetic export");
  expect(result.pdfs).toBe(1);
  expect(result.omitted).toBe(7);
  const files = unzipSync(result.zip),
    inventory = JSON.parse(strFromU8(files["Export inventory.json"]!));
  expect(inventory).toMatchObject({ selected: 8, included: 1, omitted: 7 });
  expect(
    Object.fromEntries(
      inventory.items.map((item: { reportId: string; reason: string }) => [
        item.reportId,
        item.reason,
      ]),
    ),
  ).toEqual({
    good: "",
    http: "read-failed",
    empty: "empty",
    html: "not-pdf",
    damaged: "invalid-pdf",
    header: "invalid-pdf",
    mismatch: "digest-mismatch",
    missing: "unavailable",
  });
  const rows = csvRows(strFromU8(files["Report list.csv"]!)),
    head = rows.shift()!;
  const records = rows.map((row) => Object.fromEntries(head.map((name, i) => [name, row[i]])));
  const html = strFromU8(files["Report Summary.html"]!);
  expect(Object.keys(files).filter((p) => p.endsWith(".pdf"))).toHaveLength(1);
  for (const item of inventory.items) {
    const row = records.find((row) => row["ReportId"] === item.reportId)!;
    expect(row["ExportPath"]).toBe(item.path);
    expect(row["PDFInclusion"]).toBe(item.state);
    expect(html).toContain(item.path);
    if (item.state === "included") {
      expect(Array.from(files[item.path]!)).toEqual(Array.from(good));
      expect(digest(files[item.path]!)).toBe(digest(good));
    } else expect(files[item.path]).toBeUndefined();
  }
  expect(records[0]?.["PrintedResultStatus"]).toBe("NOT OK");
  expect(JSON.parse(records[0]!["PrintedReadings"]!)).toEqual(reports[0]!.measurements);
  expect(records[0]?.["ExtractionIncomplete"]).toBe("true");
  expect(JSON.stringify(reports)).toBe(before);
});
it("supports xref streams and rejects a broken pointer instead of relying on PDF reader repair", async () => {
  const valid = syntheticXrefStreamPdf(),
    damaged = new TextEncoder().encode(
      new TextDecoder().decode(syntheticPdf()).replace(/startxref\n\d+/, "startxref\n0"),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => new Response(url.endsWith("valid") ? valid : damaged)),
  );
  const result = await buildZip([r("valid"), r("broken")], "Synthetic xref controls");
  expect(result.pdfs).toBe(1);
  expect(result.omitted).toBe(1);
  expect(result.inventory.find((item) => item.reportId === "broken")?.reason).toBe("invalid-pdf");
  const path = result.inventory.find((item) => item.reportId === "valid")!.path;
  expect(digest(unzipSync(result.zip)[path]!)).toBe(digest(valid));
});
it("reports all omissions truthfully, including invalid digests and failed local reads", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("read")) throw Error("SYNTHETIC private path not for inventory");
      return new Response(syntheticPdf());
    }),
  );
  const result = await buildZip(
    [r("digest", { contentDigest: "invalid" }), r("read")],
    "Synthetic unavailable",
  );
  expect(result.pdfs).toBe(0);
  expect(result.omitted).toBe(2);
  expect(result.inventory.map((item) => item.reason)).toEqual([
    "digest-unverifiable",
    "read-failed",
  ]);
  expect(Object.keys(unzipSync(result.zip)).some((path) => path.endsWith(".pdf"))).toBe(false);
  expect(JSON.stringify(result.inventory)).not.toContain("private path");
});
it("allocates deterministic unique paths once for same-time names and same-model units", async () => {
  const unitA = newUnit("Same synthetic name", "xcite"),
    unitB = newUnit("Same synthetic name", "xcite");
  const identityA = {
    state: "assigned" as const,
    unitId: unitA.id,
    archiveRoot: unitA.archiveRoot,
    printed: [],
  };
  const reports = [
    r("c", { identity: identityA }),
    r("a", { identity: identityA }),
    r("b", { identity: identityA, printedStatus: "Aborted" }),
    r("d", {
      identity: {
        state: "assigned",
        unitId: unitB.id,
        archiveRoot: unitB.archiveRoot,
        printed: [],
      },
    }),
  ];
  expect([...savedPaths(reports)]).toEqual([...savedPaths([...reports].reverse())]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(syntheticPdf())),
  );
  const result = await buildZip(reports, "Synthetic collisions"),
    files = unzipSync(result.zip);
  expect(result.pdfs).toBe(4);
  expect(new Set(result.inventory.map((item) => item.unitId))).toEqual(
    new Set([unitA.id, unitB.id]),
  );
  expect(Object.keys(files).filter((p) => p.endsWith(".pdf"))).toHaveLength(4);
  const rows = csvRows(strFromU8(files["Report list.csv"]!)),
    head = rows.shift()!;
  for (const row of rows) {
    const p = row[head.indexOf("ExportPath")]!;
    expect(row[head.indexOf("File")]).toBe(p.split("/").at(-1));
    expect(Array.from(files[p]!)).toEqual(Array.from(syntheticPdf()));
    expect(digest(files[p]!)).toBe(digest(syntheticPdf()));
  }
  for (const report of reports)
    expect(
      rows.find((row) => row[head.indexOf("ReportId")] === report.id)?.[
        head.indexOf("PrintedResultStatus")
      ],
    ).toBe(report.printedStatus);
});
it.each([
  "=1+1",
  "+SUM(1)",
  "-2+3",
  "@SUM(1)",
  " \t\r=1",
  "\u0000\u001f@1",
  "\ufeff-1",
  "\u200b=1",
  "\u202e@1",
])("neutralizes untrusted formula text %j only at CSV presentation", (name) => {
  const report = r("=ID", { fileName: name, importRelativePath: name });
  const rows = csvRows(buildCsv([report])),
    head = rows[0]!,
    row = rows[1]!;
  expect(row[head.indexOf("Original file")]).toBe("'" + name);
  expect(row[head.indexOf("ReportId")]).toBe("'=ID");
  expect(row[head.indexOf("SourceRelativePath")]).toBe("'" + name);
  expect(row[head.indexOf("FlaggedReadings")]).toBe("1");
  expect(report.fileName).toBe(name);
});
it("round-trips quotes/newlines/CR and escapes every summary metadata field", () => {
  const report = r("safe", {
    fileName: 'synthetic,"quoted"\rline\nnext.pdf',
    time: '<img src=x onerror="bad">',
  });
  const rows = csvRows(buildCsv([report]));
  expect(rows[1]![rows[0]!.indexOf("Original file")]).toBe(report.fileName);
  const html = buildSummaryHtml([report], "<script>SYNTHETIC</script>");
  expect(html).toContain("Manager summary");
  expect(html).toContain("Printed results");
  expect(html).toContain("Filing categories");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;img");
});
it("organized output uses the same verified inventory and never renames within a package or replaces older exports", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(syntheticPdf())),
  );
  const prepared = await buildExportFiles([r("a"), r("b")], "Synthetic organized");
  const contents = new Map<string, Uint8Array>(),
    directories = new Set(["", "CTQA-Export"]);
  contents.set("CTQA-Export/retained.txt", new TextEncoder().encode("SYNTHETIC RETAINED"));
  let fail = false;
  const directory = (prefix: string): ExportDirectory => ({
    async getDirectoryHandle(name, options) {
      const next = [prefix, name].filter(Boolean).join("/");
      if (!directories.has(next) && !options?.create)
        throw new DOMException("Not found", "NotFoundError");
      directories.add(next);
      return directory(next);
    },
    async getFileHandle(name) {
      return {
        createWritable: async () => ({
          write: async (blob: Blob) => {
            if (fail) throw Error("SYNTHETIC write denied");
            const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result as ArrayBuffer);
              reader.onerror = () => reject(reader.error);
              reader.readAsArrayBuffer(blob);
            });
            contents.set([prefix, name].filter(Boolean).join("/"), new Uint8Array(bytes));
          },
          close: async () => {},
        }),
      };
    },
  });
  expect(await writeExportDirectory(directory(""), prepared.files)).toBe("CTQA-Export_2");
  for (const [relative, bytes] of Object.entries(prepared.files))
    expect(digest(contents.get("CTQA-Export_2/" + relative)!)).toBe(digest(bytes));
  expect(new TextDecoder().decode(contents.get("CTQA-Export/retained.txt"))).toBe(
    "SYNTHETIC RETAINED",
  );
  fail = true;
  await expect(writeExportDirectory(directory(""), prepared.files)).rejects.toThrow(
    /may be partial.*No complete copy/,
  );
  expect(new TextDecoder().decode(contents.get("CTQA-Export/retained.txt"))).toBe(
    "SYNTHETIC RETAINED",
  );
  for (const [relative, bytes] of Object.entries(prepared.files))
    expect(digest(contents.get("CTQA-Export_2/" + relative)!)).toBe(digest(bytes));
});
it("portable ZIP is explicitly folders/settings only with exact metadata and distinct same-model unit roots", async () => {
  const a = newUnit("Same synthetic name", "xcite"),
    b = newUnit("Same synthetic name", "xcite");
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [a, b],
    sources: [],
    assignments: {},
  });
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const files = unzipSync(await buildUsbPackage(config, "https://example.invalid"));
  const expected = usbFiles(config, "https://example.invalid");
  expect(Object.keys(files).sort()).toEqual(Object.keys(expected).sort());
  for (const [name, text] of Object.entries(expected)) expect(strFromU8(files[name]!)).toBe(text);
  expect(Object.keys(files).some((p) => p.endsWith(".pdf"))).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
  expect(files[`CTQA/Reports/${a.archiveRoot}/Put PDFs here.txt`]).toBeDefined();
  expect(files[`CTQA/Reports/${b.archiveRoot}/Put PDFs here.txt`]).toBeDefined();
});
it("releases a download object URL even if the download request throws, without claiming delivery", () => {
  vi.useFakeTimers();
  const revoke = vi.fn();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic-download");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoke);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    throw Error("SYNTHETIC request denied");
  });
  try {
    expect(() => download("synthetic.zip", new Uint8Array([1]), "application/zip")).toThrow();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:synthetic-download");
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("byte-only verification never fetches, keeps original bytes private and refuses explicit cancellation", async () => {
  const { verifyExportPdfBytes } = await import("./qa-export-pdf");
  const bytes = syntheticPdf(),
    original = bytes.slice(),
    network = vi.fn(() => {
      throw Error("NETWORK_FORBIDDEN");
    });
  vi.stubGlobal("fetch", network);
  const verified = await verifyExportPdfBytes(bytes, digest(bytes));
  expect(Array.from(verified.bytes)).toEqual(Array.from(original));
  expect(Array.from(bytes)).toEqual(Array.from(original));
  expect(verified.bytes.buffer).not.toBe(bytes.buffer);
  verified.bytes.fill(0);
  expect(Array.from(bytes)).toEqual(Array.from(original));
  expect(network).not.toHaveBeenCalled();
  const signal = new AbortController();
  signal.abort();
  await expect(
    verifyExportPdfBytes(bytes, digest(bytes), { signal: signal.signal }),
  ).rejects.toMatchObject({ reason: "aborted" });
  expect(network).not.toHaveBeenCalled();
});

it("keeps inspection history scoped and reports missing copies without exporting notes", async () => {
  const history = ["selected", "hidden"].map((id) => ({
    id,
    previous: undefined,
    type: "Daily" as const,
    at: 12345,
    note: "private-note",
  }));
  const out = await buildZip([r("selected")], "Selected", undefined, {
    history,
    today: "2026-12-16",
  });
  const files = unzipSync(out.zip);
  const log = strFromU8(files["Filing history.csv"]!);
  expect(log).toContain("selected");
  expect(log).not.toMatch(/hidden|private-note/);
  expect(strFromU8(files["Package completeness.csv"]!)).toContain("2026-12,1,0,1,1,1,1");
  expect(out.omitted).toBe(1);
});
