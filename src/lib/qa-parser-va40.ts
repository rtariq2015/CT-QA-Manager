import { headerIdentityEvidence } from "./qa-identity";
import { printedProgram } from "./qa-filing-evidence";
import { PdfReadError } from "./qa-read-error";
import {
  wrappedExternalNote,
  wrappedPrefixNote,
  XCITE_MARKER_NOTE,
  XCITE_TABLE_LAYOUT_NOTE,
  XCITE_REFERENCE_NOTE,
  referenceSummary,
  signedNumbers,
  distinctMeasurements,
  isReferenceTest,
  normalizeTestLabel,
  validReportTimestamp,
} from "./qa-parser-validation";
import { type Measurement, type MetricId, type Report } from "./qa-data";
import type { PdfTextPage, PrintedSection, PrintedStatus } from "./qa-parser";
import { va40ContrastHeader } from "./qa-va40-contrast";

// syngo CT VA40 layout (SOMATOM X.cite): MM/DD/YYYY dates, a summary table of
// "Test (IEC Constancy)  date time  OK|Not OK", single tube (System A) tables
// with a "Tolerance: a … b" header line. Only printed values and limits are read.

const NUM = "[-+]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[eE][-+]?\\d+)?";
const RANGE = new RegExp(`(${NUM})\\s*(?:…|\\.\\.\\.)\\s*(${NUM})`, "g");
const SLICE_ROW = /^\d+\s+\S/;
const READING_ROW = new RegExp(`^(\\d+)\\s+((?:(?:${NUM})\\s*)+)`);
const THICKNESS_ROW = new RegExp(
  `^(\\d+)\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s*(?:…|\\.\\.\\.)\\s*(${NUM})`,
);
const MARKER_STATUS = /\b(Not OK|Aborted|OK|In Tol\.|Out Tol\.)\s*$/i;
// Unlike a table-wide tolerance, these limits belong only to this printed row.
const INDIVIDUAL_LIMIT = new RegExp(
  `^([1-9]\\d*|Center|Diff\\.(?:3|6|9|12))\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s*(?:…|\\.\\.\\.)\\s*(${NUM})(?:\\s+(?:In Tol\\.|Out Tol\\.|OK|Not OK))?$`,
  "i",
);
const CONTRAST_ROW = new RegExp(
  `^([1-9]\\d*)\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(?:In Tol\\.|Out Tol\\.|OK|Not OK)$`,
  "i",
);
const firstWord = (s: string) => /^[A-Za-z]+/.exec(s)?.[0].toLowerCase();
const num = (s: string) => Number(s.replaceAll(",", ""));
const ranges = (s: string) =>
  [...s.matchAll(RANGE)].map((m) => [num(m[1] ?? ""), num(m[2] ?? "")] as [number, number]);

function isIncompleteSliceRow(lines: string[], index: number, rowPattern: RegExp) {
  const line = lines[index] ?? "";
  if (SLICE_ROW.test(line)) {
    // The Siemens address on the last page ("91052 Erlangen") is not a slice: a long number
    // followed by words only. Anything else, even out of sequence, still counts as damaged.
    return !/^\d{4,}\s+[^\d—–\-…]+$/.test(line) || MARKER_STATUS.test(line);
  }
  if (!/^\d+$/.test(line)) return false;
  // A bare number can also be a footer. Count it only inside a sequence of slice rows.
  const slice = Number(line);
  const before = rowPattern.exec(lines[index - 1] ?? "")?.[1];
  if (Number(before) !== slice - 1) return false;
  let nextIndex = index + 1;
  let nextSlice = slice + 1;
  while (/^\d+$/.test(lines[nextIndex] ?? "") && Number(lines[nextIndex]) === nextSlice) {
    nextIndex += 1;
    nextSlice += 1;
  }
  return Number(rowPattern.exec(lines[nextIndex] ?? "")?.[1]) === nextSlice;
}

export const isVa40 = (all: string) =>
  /\|\s*SOMATOM\s+X\.cite\s*\|/.test(all) || /Product\s+Name\s*:?\s+SOMATOM\s+X\.cite\b/.test(all);

function iso(m: string, d: string, y: string) {
  return `${y}-${m}-${d}`;
}
function time24(h: string, mi: string, s: string, ap: string) {
  if (Number(h) < 1 || Number(h) > 12) return "";
  let n = Number(h) % 12;
  if (ap.toUpperCase() === "PM") n += 12;
  return `${String(n).padStart(2, "0")}:${mi}:${s}`;
}

function metricFor(test: string): MetricId | undefined {
  test = test.replace(/^Reference\s+/i, "");
  if (/Sagittal/.test(test)) return "sagcor";
  if (/^External Light\s*marker$/i.test(test)) return "externalmarker";
  if (/^Light\s*marker/i.test(test)) return "lightmarker";
  if (/Topogram/.test(test)) return "topogram";
  if (/^Slice/.test(test)) return "slice";
  if (/Homogeneity/.test(test)) return "water";
  if (/Noise/.test(test)) return "noise";
  if (/MTF/.test(test)) return "mtf50";
  if (/Contrast/.test(test)) return "contrast";
  if (/Table/.test(test)) return "table";
  return undefined;
}

const UNIT: Record<MetricId, string> = {
  water: "HU",
  noise: "HU",
  homogeneity: "HU",
  slice: "mm",
  mtf50: "lp/cm",
  mtf10: "lp/cm",
  ctdi: "mGy/100mAs",
  lightmarker: "mm",
  externalmarker: "mm",
  sagcor: "mm",
  topogram: "mm",
  table: "mm",
  lowcontrast: "mm",
  contrast: "1/HUcm",
  air: "HU",
};

export function parseVa40Pages(pages: PdfTextPage[], filename: string, sizeKb: number): Report {
  const identityEvidence = headerIdentityEvidence(pages, "va40");
  if (!identityEvidence.modelEvidence?.some((e) => e.model === "xcite"))
    throw new PdfReadError(
      "scanner-unrecognized",
      "Scanner identity could not be matched. This PDF needs manual review.",
    );
  const all = pages
    .flatMap((p) => p.lines)
    .join("\n")
    .replaceAll("\u00a0", " ");
  // Summary rows; the printed result may sit on the following line.
  const sections: PrintedSection[] = [];
  const wrappedLabels = new Set<string>();
  let summaryIncomplete = false;
  let stamp: { date: string; time: string } | undefined;
  const summaryPages = pages.filter((p) =>
    p.lines.some((l) => /^\s*Summary(?:\s*\(continued\))?\s*$/i.test(l)),
  );
  for (const summaryPage of summaryPages) {
    // PDF text extraction can split a single function label across lines.
    // Join only known pairs so an external marker cannot become a regular one.
    const rawSummary = summaryPage.lines.map(normalizeTestLabel).filter(Boolean).join("\n");
    const text = rawSummary
      // Some summary cells wrap the trailing Reference) below the date and result.
      .replace(
        /\((?:IEC )?Constancy (\d{2}\/\d{2}\/\d{4} [^\n]+(?:\n(?:Not OK|OK|Aborted))?)\nReference\)/gi,
        "(IEC Constancy Reference) $1",
      )
      .replace(
        /^([A-Z][A-Za-z/ ]+?) \((?:IEC\s+)?Constancy\s+Reference\)/gim,
        "Reference $1 (IEC Constancy)",
      )
      .replace(/\(IEC\nConstancy\)/gi, "(IEC Constancy)")
      .replace(/^((?:Reference )?Sagittal\s*\/)\n(?=Coronal\b)/gim, "$1")
      .replace(/^((?:Reference )?Sagittal\/Coronal)\n(?=Light\s*marker\b)/gim, "$1 ")
      .replace(/^((?:Reference )?External)\n(?=Light\s*marker\b)/gim, "$1 ")
      .replace(
        /^((?:Reference )?(?:(?:External|Sagittal\/Coronal) )?Light)\n(?=marker\b)/gim,
        "$1 ",
      )
      .replace(/^((?:Reference )?Table)\n(?=Positioning\b)/gim, "$1 ")
      .replace(
        /^Reference\n(?=(?:(?:(?:External|Sagittal\/Coronal) )?Light\s*marker|MTF|Slice|Noise|Homogeneity|Contrast|Table Positioning|Topogram Positioning)\b)/gim,
        "Reference ",
      );
    if (/^External\nLight\s*marker\b/im.test(rawSummary))
      wrappedLabels.add(wrappedExternalNote(summaryPage.page));
    if (/^(?:Reference|(?:Reference )?Sagittal\/(?:Coronal)?)\n/im.test(rawSummary))
      wrappedLabels.add(wrappedPrefixNote(summaryPage.page));
    const summaryLines = text.split("\n");
    // Validate every recognizable dated row, including rows omitted by the full parser.
    for (let i = 0; i < summaryLines.length; i++) {
      // A supported summary label may be followed immediately by its dated row.
      const line = summaryLines[i]!;
      const previous = summaryLines[i - 1] ?? "";
      const logicalRow =
        /^\d{2}\/\d{2}\/\d{4}\b/.test(line) &&
        /^[A-Z][A-Za-z/ ]+(?:\(IEC Constancy\))?$/i.test(previous)
          ? `${previous} ${line}`
          : line;
      const candidate =
        /^[A-Z][A-Za-z/ ]+?(?:\s*\(IEC Constancy\))?\s+\d{2}\/\d{2}\/\d{4}\s+\d{1,2}:\d{2}:\d{2}\s*[AP]M\s*(.*)$/i.exec(
          logicalRow,
        );
      if (!candidate) continue;
      const tail = candidate[1]!.trim();
      if (
        !/^(?:Not\s+OK|OK|Aborted)$/i.test(tail) &&
        !(tail === "" && /^(?:Not\s+OK|OK|Aborted)$/i.test(summaryLines[i + 1] ?? ""))
      )
        summaryIncomplete = true;
    }
    const matchedDates = new Set<number>();
    const row =
      /([A-Z][A-Za-z/ ]+?)(?:\s*\(IEC Constancy\))?\s+(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*([AP]M)\s*\n?\s*(Not\s+OK|OK|Aborted)\b/gi;
    for (const m of text.matchAll(row)) {
      matchedDates.add(m.index + m[0].search(/\d{2}\/\d{2}\/\d{4}/));
      const label = normalizeTestLabel(
        (m[1] ?? "").replace(/^(?:Function Start Time Result|Result)\s*/, ""),
      );
      const result = (m[9] ?? "").toUpperCase();
      sections.push({
        label,
        status: result === "OK" ? "OK" : result === "ABORTED" ? "Aborted" : "NOT OK",
        page: summaryPage.page,
      });
      if (!stamp)
        stamp = { date: iso(m[2]!, m[3]!, m[4]!), time: time24(m[5]!, m[6]!, m[7]!, m[8]!) };
    }
    // A damaged name must not hide a printed exception behind another row's OK.
    // Keep the page for review without assigning a test or crediting a pass.
    const dated =
      /\b\d{2}\/\d{2}\/\d{4}\s+\d{1,2}:\d{2}:\d{2}\s*[AP]M\b[ \t]*(?:\n[ \t]*)?(Not\s+OK|Aborted|OK)\b/gi;
    for (const entry of text.matchAll(dated)) {
      if (matchedDates.has(entry.index)) continue;
      summaryIncomplete = true;
      const status = entry[1];
      if (status && /^(Not\s+OK|Aborted)$/i.test(status))
        sections.push({
          label: "Unmatched summary row",
          status: /^Aborted$/i.test(status) ? "Aborted" : "NOT OK",
          page: summaryPage.page,
        });
    }
  }
  if (!stamp) {
    const f = /(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*([AP]M)/.exec(all);
    if (!f)
      throw new PdfReadError(
        "invalid-report-date",
        "Report date could not be read. This PDF needs manual review.",
      );
    stamp = { date: iso(f[1]!, f[2]!, f[3]!), time: time24(f[4]!, f[5]!, f[6]!, f[7]!) };
  }

  if (!validReportTimestamp(stamp.date, stamp.time))
    throw new PdfReadError(
      "invalid-report-date",
      "Report date or time could not be read. This PDF needs manual review.",
    );

  const measurements: Measurement[] = [];
  let extractionIncomplete = summaryIncomplete;
  let markerUnresolved = false;
  let test = "";
  let metric: MetricId | undefined;
  let mode = "";
  let kv: number | undefined;
  let sliceVoltage: number | undefined;
  let kernel = "";
  type Col = { metric: MetricId; band: [number, number]; position?: string; skipRef?: boolean };
  let cols: Col[] = [];
  let kind: "rows" | "slice" | "marker" | "table" | "individual" | "positions" | "contrast" | "" =
    "";
  let currentSlice: number | undefined;
  const positions = new Set<string>();
  let awaitingRow = false;
  const finishTable = () => {
    if (awaitingRow) extractionIncomplete = true;
    awaitingRow = false;
  };
  const finishPositions = () => {
    if (currentSlice !== undefined && positions.size !== 5) extractionIncomplete = true;
    positions.clear();
    currentSlice = undefined;
  };
  let pending: MetricId[] = [];
  let pendingPos: (string | undefined)[] = [];
  let pendingRef = false;
  let markerBuf: string[] = [];
  const flushMarker = () => {
    extractionIncomplete ||= markerUnresolved;
    markerUnresolved = false;
    markerBuf = [];
  };
  const push = (
    m: MetricId,
    value: number,
    band: [number, number],
    page: number,
    extra: Partial<Measurement> & { where: string },
  ) => {
    if (![value, ...band].every(Number.isFinite) || band[0] > band[1]) {
      extractionIncomplete = true;
      return;
    }
    if ((kv === undefined || !mode) && m !== "table") extractionIncomplete = true;
    const { where, ...rest } = extra;
    measurements.push({
      metric: m,
      context: `${kv === undefined ? "Voltage unknown" : `${kv} kV`} · ${mode || "Mode unknown"} · Tube A · ${where}${kernel ? ` · ${kernel}` : ""}`,
      tube: "A",
      ...(mode ? { mode } : {}),
      ...(kv === undefined ? {} : { kv }),
      kernel,
      value,
      unit: UNIT[m],
      lower: band[0],
      upper: band[1],
      baseline: null,
      page,
      referenceTest: isReferenceTest(test),
      limitSource: "printed",
      ...rest,
    });
  };

  // The scanner line on each page starts with the facility name, which can also be printed on other lines.
  const facility = firstWord(/^[ \t\d]*([A-Za-z][^|\n]*)\|[ \t]*SOMATOM/m.exec(all)?.[1] ?? "");
  for (const p of pages) {
    if (p.lines.some((l) => /Table of Contents/.test(l))) continue;
    const lines = p.lines
      .map((l) =>
        signedNumbers(l)
          .replaceAll("\u00a0", " ")
          .replace(/S_t_a_t_u_s\S*/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (/^©|\| SOMATOM/.test(line)) continue;
      const h = /^(\d{1,2})\s*([A-Z][A-Za-z/ ]+?)(?:\s*\(IEC.*)?$/.exec(line);
      if (
        h?.[2] &&
        !/\d+\.\d/.test(line) &&
        metricFor(h[2].trim()) &&
        /\(IEC/.test(line + (lines[i + 1] ?? ""))
      ) {
        flushMarker();
        finishTable();
        finishPositions();
        const heading = h[2].trim();
        const referenceSuffix = /^[^(]*\(IEC\s+Constancy\s+Reference\)/i.test(
          [line, lines[i + 1], lines[i + 2]].join(" "),
        );
        test = referenceSuffix && !isReferenceTest(heading) ? "Reference " + heading : heading;
        metric = metricFor(test);
        mode = "";
        kv = undefined;
        sliceVoltage = undefined;
        kernel = "";
        cols = [];
        kind = "";
        pending = [];
        continue;
      }
      const sub = /^\d+\.\d+\.\d+(?:\.\d+)?\s+(.+)$/.exec(line);
      if (sub?.[1] && !/Single Source|^Results for System A$/.test(sub[1])) {
        flushMarker();
        finishTable();
        finishPositions();
        kv = sliceVoltage;
        kernel = "";
        pending = [];
        mode = sub[1].replace(/^Typical\s+/, "").replace(/^./, (c) => c.toUpperCase());
        cols = [];
        kind = "";
      }
      const v = /^Voltage\s+(\d+)\s*kV/.exec(line);
      if (v?.[1]) {
        kv = Number(v[1]);
        if (metric === "slice" && !mode) sliceVoltage = kv;
      }
      const k = /^Kernel\s+(\S+)/.exec(line);
      if (k?.[1]) kernel = k[1];
      if (!metric) continue;

      const result = /^(?:Test Parameters )?Test Results (NOT\s+OK|Aborted)$/i.exec(line);
      if (result) {
        const status: PrintedStatus = /^Aborted$/i.test(result[1]!) ? "Aborted" : "NOT OK";
        if (!sections.some((section) => section.label === test && section.status === status)) {
          sections.push({ label: test, status, page: p.page });
          extractionIncomplete = true;
        }
      }
      // Persist unfinished marker evidence before any new table discards it.
      if (/^(?:Slice |Mode Description |Position Continuous Move)/.test(line)) flushMarker();
      // Table headers
      const next = lines[i + 1];
      if (
        (metric === "noise" &&
          line === "Slice Results for System A [HU] Status" &&
          next === "Reference Tolerance") ||
        (metric === "water" &&
          line === "Water Value Results" &&
          next === "Slice Result [HU]" &&
          lines[i + 2] === "Reference Tolerance")
      ) {
        finishPositions();
        pending = [];
        cols = [];
        finishTable();
        awaitingRow = true;
        kind = "individual";
        i += metric === "water" ? 2 : 1;
        continue;
      }
      if (metric === "water" && /^Slice [1-9]\d*$/.test(line) && next === "Position Result [HU]") {
        finishTable();
        const slice = Number(line.slice(6));
        // A continued slice repeats the slice number and column headings.
        if (slice !== currentSlice) finishPositions();
        currentSlice = slice;
        pending = [];
        cols = [];
        if (lines[i + 2] !== "Reference Tolerance") {
          kind = "";
          extractionIncomplete = true;
        } else {
          kind = "positions";
          i += 2;
        }
        continue;
      }
      if (metric === "water" && line === "Water Value Results" && next === "Slice Result [HU]") {
        extractionIncomplete = true;
        kind = "";
        pending = [];
        cols = [];
        continue;
      }
      const contrast = metric === "contrast" ? va40ContrastHeader(lines, i) : undefined;
      if (contrast) {
        finishTable();
        cols = [];
        pending = [];
        if (contrast.invalid) {
          extractionIncomplete = true;
          kind = "";
        } else {
          awaitingRow = true;
          kind = "contrast";
          cols = (["water", "air", "contrast"] as const).map((metric, j) => ({
            metric,
            band: contrast.bands[j]!,
          }));
          i = contrast.last;
        }
        continue;
      }
      if (/^Slice Water Value Results for System A/.test(line)) {
        pending = ["water"];
        pendingPos = [undefined];
        pendingRef = false;
        kind = "rows";
        cols = [];
        continue;
      }
      if (/^Slice Center \[HU\] Diff\.3/.test(line)) {
        pending = ["water", "homogeneity", "homogeneity", "homogeneity", "homogeneity"];
        pendingPos = [undefined, "3 o'clock", "6 o'clock", "9 o'clock", "12 o'clock"];
        pendingRef = false;
        kind = "rows";
        cols = [];
        continue;
      }
      if (/^Slice Results for System A \[HU\]/.test(line) && metric === "noise") {
        pending = ["noise"];
        pendingPos = [undefined];
        pendingRef = false;
        kind = "rows";
        cols = [];
        continue;
      }
      if (/^Slice 50% \[lp\/cm\] 10%/.test(line)) {
        pending = ["mtf50", "mtf10"];
        pendingPos = [undefined, undefined];
        pendingRef = true;
        kind = "rows";
        cols = [];
        continue;
      }
      if (/^Slice Water \[HU\] CT Air \[HU\] Contrast Scale/.test(line)) {
        pending = ["water", "air", "contrast"];
        pendingPos = [undefined, undefined, undefined];
        pendingRef = false;
        kind = "rows";
        cols = [];
        continue;
      }
      if (/^Slice System A \[mm\]/.test(line)) {
        kind = "slice";
        cols = [];
        continue;
      }
      const splitSagCor =
        metric === "sagcor" &&
        line === "Mode Description Status" &&
        lines[i - 1] === "Sagittal Lightmarker Coronal Lightmarker" &&
        next === "[mm] [mm]";
      if (splitSagCor || /^Mode Description (?:Result \[mm\]|Sagittal Lightmarker)/.test(line)) {
        pending = metric === "sagcor" ? ["sagcor", "sagcor"] : [metric];
        pendingPos = metric === "sagcor" ? ["Sagittal", "Coronal"] : [undefined];
        kind = "marker";
        markerUnresolved = true;
        cols = [];
        markerBuf = [];
        pendingRef = false;
        continue;
      }
      if (/^Position Continuous Move/.test(line)) {
        kind = "table";
        continue;
      }

      // Collect tolerance bands for the pending header (may span several lines).
      if (pending.length && cols.length < pending.length) {
        for (const b of ranges(line))
          if (cols.length < pending.length)
            cols.push({
              metric: pending[cols.length]!,
              band: b,
              ...(pendingPos[cols.length] ? { position: pendingPos[cols.length]! } : {}),
              skipRef: pendingRef,
            });
        if (/Tolerance/.test(line) || ranges(line).length) continue;
      }

      if (kind === "individual" || kind === "positions") {
        const byPosition = kind === "positions";
        const row = INDIVIDUAL_LIMIT.exec(line);
        if (!row || byPosition !== /^(?:Center|Diff\.)/.test(row[1]!)) {
          if (/^(?:Center\b|Diff\.)/.test(line) || isIncompleteSliceRow(lines, i, INDIVIDUAL_LIMIT))
            extractionIncomplete = true;
          continue;
        }
        awaitingRow = false;
        const slice = byPosition ? currentSlice! : Number(row[1]);
        const position = byPosition && row[1]!.startsWith("Diff.") ? row[1]!.slice(5) : undefined;
        if (byPosition) {
          if (positions.has(row[1]!)) extractionIncomplete = true;
          positions.add(row[1]!);
        }
        push(
          position ? "homogeneity" : metric,
          num(row[2]!),
          [num(row[4]!), num(row[5]!)],
          p.page,
          {
            slice,
            baseline: num(row[3]!),
            where: `Slice ${slice}${position ? " · " + position + " o'clock" : ""}`,
          },
        );
      } else if (kind === "contrast") {
        const row = CONTRAST_ROW.exec(line);
        if (!row) {
          if (isIncompleteSliceRow(lines, i, CONTRAST_ROW)) extractionIncomplete = true;
          continue;
        }
        awaitingRow = false;
        cols.forEach((col, j) =>
          push(col.metric, num(row[j + 2]!), col.band, p.page, {
            slice: Number(row[1]),
            where: `Slice ${row[1]}`,
          }),
        );
      } else if (kind === "rows") {
        const r = READING_ROW.exec(line);
        if (!r?.[1] || !r[2]) {
          if (isIncompleteSliceRow(lines, i, READING_ROW)) extractionIncomplete = true;
          continue;
        }
        const vals = (r[2].match(new RegExp(NUM, "g")) ?? []).map(num);
        const stride = pendingRef ? 2 : 1;
        if (cols.length !== pending.length || vals.length !== cols.length * stride) {
          extractionIncomplete = true;
          continue;
        }
        cols.forEach((c, j) => {
          const value = vals[j * stride];
          const baseline = c.skipRef ? (vals[j * stride + 1] ?? null) : null;
          if (value === undefined) return;
          push(c.metric, value, c.band, p.page, {
            slice: Number(r[1]),
            baseline,
            where: `Slice ${r[1]}${c.position ? ` · ${c.position}` : ""}`,
          });
        });
      } else if (kind === "slice") {
        const r = THICKNESS_ROW.exec(line);
        if (r)
          push("slice", num(r[2]!), [num(r[4]!), num(r[5]!)], p.page, {
            slice: Number(r[1]),
            baseline: num(r[3]!),
            where: `Slice ${r[1]}`,
          });
        else if (isIncompleteSliceRow(lines, i, THICKNESS_ROW)) extractionIncomplete = true;
      } else if (kind === "marker") {
        // Values precede OK / Out Tol. / In Tol. on the mode description line(s).
        // Explanatory prose is never a marker result or a result continuation.
        if (/[=:]/.test(line) || /^(?:Legend|Note|Status|Result)\b/i.test(line)) continue;
        const describesMode =
          /^(?:[-+\d.—]|(?:Typical |Adult |Child )?(?:Body|Head)\b|Aa\b)/i.test(line) ||
          line.toLowerCase().startsWith(mode.replace(/ mode$/i, "").toLowerCase() || "\0");
        if (!markerBuf.length && !describesMode) continue;
        // A facility name between a value and its status may carry a street number.
        if (facility && firstWord(line) === facility && !describesMode && !MARKER_STATUS.test(line))
          continue;
        markerBuf.push(line);
        const block = markerBuf.join(" ");
        const markerStatus = MARKER_STATUS.exec(block);
        if (!markerStatus) continue;
        if (/^(?:Not OK|Aborted)$/i.test(markerStatus[1]!)) {
          const status: PrintedStatus = /^Aborted$/i.test(markerStatus[1]!) ? "Aborted" : "NOT OK";
          if (!sections.some((section) => section.label === test && section.status === status)) {
            sections.push({ label: test, status, page: p.page });
            extractionIncomplete = true;
          }
        }
        markerBuf = [];
        const head = block.slice(0, markerStatus.index) ?? "";
        // The last word of the printed mode can wrap below the status.
        const description = head + (/^(?:Head|Body);/.test(next ?? "") ? " " + next : "");
        const voltage = /\b(\d+)\s*kV;/.exec(head);
        const markerMode = /\b((?:Adult|Child) (?:Body|Head));/i.exec(
          description.replace(/\s+[-+]?\d+(?:\.\d+)?(?=\s|$)/g, "").replace(/\s+/g, " "),
        );
        if (voltage) kv = Number(voltage[1]);
        if (!mode && markerMode) mode = markerMode[1]!;
        const vals = (
          head
            .replace(/\d+kV|\d+x\d+(?:\.\d+)?mm|FFS\d+x\d+/g, "")
            .match(new RegExp(`(?:^|\\s)(${NUM})(?=\\s|$)`, "g")) ?? []
        ).map((s) => num(s.trim()));
        const tail = vals.slice(-cols.length);
        if (cols.length === pending.length && tail.length === cols.length) {
          cols.forEach((c, j) =>
            push(c.metric, tail[j]!, c.band, p.page, { where: c.position ?? "Result" }),
          );
          kind = "";
          markerUnresolved = false;
        } else extractionIncomplete = true;
      } else if (kind === "table") {
        const r = new RegExp(
          `^Position (\\d)\\s+(${NUM})\\s+(${NUM})\\s*…\\s*(${NUM})\\s+(${NUM})\\s+(${NUM})\\s*…\\s*(${NUM})`,
        ).exec(line.replace(/(?<!\.)\.{3}(?!\.)/g, "…"));
        if (r) {
          push("table", num(r[2]!), [num(r[3]!), num(r[4]!)], p.page, {
            where: `Position ${r[1]} · Continuous`,
          });
          push("table", num(r[5]!), [num(r[6]!), num(r[7]!)], p.page, {
            where: `Position ${r[1]} · Stepwise`,
          });
        } else if (/^Position \d\b/.test(line)) extractionIncomplete = true;
      }
    }
  }
  // Centre water values repeat in the homogeneity table: keep one per mode/slice.
  finishPositions();
  finishTable();
  extractionIncomplete ||= markerUnresolved;
  const unique = distinctMeasurements(measurements, true);
  const printedStatus: PrintedStatus = sections.some((s) => s.status === "NOT OK")
    ? "NOT OK"
    : sections.some((s) => s.status === "Aborted")
      ? "Aborted"
      : sections.length
        ? "OK"
        : "Not available";
  const labels = sections.map((s) => s.label);
  const referenceOnly = referenceSummary(sections) && unique.every((m) => m.referenceTest);
  const daily = sections.length === 2 && labels.includes("Noise") && labels.includes("Homogeneity");
  const suggested =
    referenceOnly || /Acceptance/.test(all.slice(0, 400))
      ? "Other"
      : daily
        ? "Daily"
        : sections.length > 2 && /IEC Constancy/.test(all.slice(0, 400))
          ? "Monthly"
          : "Other";
  return {
    identity: { state: "unassigned", ...identityEvidence },
    id: `local-${filename}-${stamp.date}-${stamp.time}`,
    scanner: "xcite",
    date: stamp.date,
    time: stamp.time,
    fileName: filename,
    sizeKb,
    type: "Other",
    suggested,
    program: referenceOnly ? "other" : printedProgram(all),
    confidence: "uncertain",
    needsReview: true,
    measurements: unique,
    pages: pages.length,
    source: "uploaded",
    printedStatus,
    printedSections: sections,
    software: /Software\s+Version\s+(\S+)/.exec(all)?.[1] ?? "Not available",
    extractionIncomplete,
    extractionNotes: [
      XCITE_MARKER_NOTE,
      XCITE_TABLE_LAYOUT_NOTE,
      ...(referenceOnly ? [XCITE_REFERENCE_NOTE] : []),
      ...wrappedLabels,
      "Partial extraction: tables with printed limits only. Check the original PDF for other tests.",
      ...(sections.length ? [] : ["Printed summary not available; no QA result inferred."]),
      ...(unique.length ? [] : ["No supported measurement tables found."]),
      ...(extractionIncomplete
        ? [
            "Some printed results, measurements, limits or acquisition context are incomplete or unresolved. Check the original PDF.",
          ]
        : []),
    ],
  };
}
