import { strongestPrintedStatus } from "@/lib/qa-report-status";
import { useMemo, useState } from "react";
import {
  addDays,
  METRICS,
  trendEvidence,
  isOutOfLimit,
  type Report,
  type TrendCohort,
  type TrendWindow,
  type TrendPoint,
} from "@/lib/qa-data";
import { validReportTimestamp } from "@/lib/qa-parser-validation";
import { csvCell, download } from "@/lib/qa-library";
import { Button } from "@/components/ui/button";

function overviewData(reports: Report[], groups: TrendCohort[], range: TrendWindow) {
  const dated = reports.filter((r) => validReportTimestamp(r.date, "00:00"));
  const latest = dated
    .map((r) => r.date)
    .sort()
    .at(-1);
  const bounds =
    typeof range === "number"
      ? { start: latest ? addDays(latest, 1 - range) : "", end: latest ?? "" }
      : range;
  const included = new Set(dated.filter((r) => r.date >= bounds.start && r.date <= bounds.end));
  const months = new Map<string, { total: number; flagged: number }>();
  for (const r of included) {
    const key = r.date.slice(0, 7);
    const row = months.get(key) ?? { total: 0, flagged: 0 };
    row.total++;
    if (strongestPrintedStatus(r) === "NOT OK") row.flagged++;
    months.set(key, row);
  }
  const withData = new Set<Report>();
  let count = 0;
  const series = groups
    .flatMap((group) => {
      const points = group.points.filter((p) => included.has(p.r));
      if (!points.length) return [];
      for (const p of points) withData.add(p.r);
      count += points.length;
      return [{ group, points, line: trendEvidence(group, points).sufficient }];
    })
    .sort((a, b) => Number(b.line) - Number(a.line) || b.points.length - a.points.length);
  // Surface one group per measurement before showing additional settings.
  const seen = new Set<string>();
  const first = series.filter(({ group }) => {
    if (seen.has(group.metric)) return false;
    seen.add(group.metric);
    return true;
  });
  const featured = new Set(first);
  return {
    bounds,
    series: [...first, ...series.filter((item) => !featured.has(item))],
    months: [...months].sort(([a], [b]) => a.localeCompare(b)),
    count,
    total: included.size,
    missing: included.size - withData.size,
    undated: reports.length - dated.length,
    outside: dated.length - included.size,
  };
}
type Summary = ReturnType<typeof overviewData>;
type Series = Summary["series"][number];
const label = (group: TrendCohort) =>
  METRICS.find((m) => m.id === group.metric)?.label ?? group.metric;
function overviewCsv(name: string, data: Summary) {
  const rows: (string | number)[][] = [
    [
      "Scanner",
      "Series",
      "Measurement",
      "Settings",
      "Date",
      "Time",
      "Report",
      "File",
      "Page",
      "Reading",
      "Value",
      "Unit",
      "Lower",
      "Upper",
      "Baseline",
      "Reference date",
      "Printed status",
      "Incomplete extraction",
      "Chart",
    ],
  ];
  data.series.forEach(({ group, points, line }, i) => {
    for (const { r, m, ordinal } of points)
      rows.push([
        name,
        i + 1,
        label(group),
        group.label,
        r.date,
        r.time,
        r.id,
        r.fileName,
        m.page,
        ordinal + 1,
        m.value,
        m.unit,
        m.lower,
        m.upper,
        m.baseline ?? "",
        m.referenceDate ?? "",
        strongestPrintedStatus(r),
        String(!!r.extractionIncomplete),
        line ? "Line" : "Points",
      ]);
  });
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
function Volume({ data }: { data: Summary }) {
  const max = data.months.reduce((n, [, m]) => Math.max(n, m.total), 1);
  return (
    <section className="rounded-xl border bg-card p-4">
      <h3 className="font-semibold">Reports by month</h3>
      <p className="mb-3 text-sm">
        Teal shows total reports. Red shows the number printed NOT OK within that total.
      </p>
      <div className="flex gap-4 overflow-x-auto pb-2">
        {data.months.map(([month, m]) => (
          <div key={month} className="min-w-20 flex-1 text-center text-xs tabular-nums">
            <strong>{m.total} total</strong>
            <svg
              viewBox="0 0 64 80"
              width="64"
              height="80"
              style={{ margin: "4px auto" }}
              aria-hidden="true"
            >
              <rect
                x="7"
                width="22"
                y={80 - (80 * m.total) / max}
                height={(80 * m.total) / max}
                fill="#0d9488"
              />
              <rect
                x="34"
                width="22"
                y={80 - (80 * m.flagged) / max}
                height={(80 * m.flagged) / max}
                fill="#dc4545"
              />
            </svg>
            <div>{m.flagged} NOT OK</div>
            <strong>{month}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}
function Plot({ item, open }: { item: Series; open?: (p: TrendPoint) => void }) {
  const { group, points, line } = item;
  const first = points[0]!,
    last = points[points.length - 1]!;
  let low = first.m.value,
    high = low;
  for (const { m } of points) {
    low = Math.min(low, m.value);
    high = Math.max(high, m.value);
  }
  const coords = points.map(({ m }, i) => [
    points.length === 1 ? 200 : 10 + (380 * i) / (points.length - 1),
    high === low ? 52 : 94 - (84 * (m.value - low)) / (high - low),
  ]);
  return (
    <article className="min-w-0 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap justify-between gap-2 font-semibold">
        <h3>{label(group)}</h3>
        <span>
          {points.length} {points.length === 1 ? "reading" : "readings"}
        </span>
      </div>
      <p className="my-1 break-words text-xs text-muted-foreground">{group.label}</p>
      <p className="text-sm">
        Range {low} – {high} {first.m.unit}
      </p>
      <svg
        viewBox="0 0 400 104"
        width="100%"
        role="img"
        aria-label={label(group) + " readings in report order"}
      >
        {[10, 52, 94].map((y) => (
          <path key={y} d={`M10 ${y}h380`} stroke="currentColor" opacity=".15" />
        ))}
        {line && (
          <polyline
            points={coords.map((c) => c.join(",")).join(" ")}
            fill="none"
            stroke="#0d9488"
            strokeWidth="2"
          />
        )}
        {points.map((p, i) => (
          <circle
            key={i}
            cx={coords[i]![0]}
            cy={coords[i]![1]}
            r={isOutOfLimit(p.m) ? 5 : points.length > 80 ? 2 : 4}
            fill={isOutOfLimit(p.m) ? "#dc4545" : "#0d9488"}
            className="cursor-pointer hover:stroke-current"
            onClick={() => open?.(p)}
          >
            <title>
              {p.r.date} {p.r.time} · {p.m.value} {p.m.unit} · page {p.m.page}
            </title>
          </circle>
        ))}
      </svg>
      <div className="flex justify-between text-xs">
        <span>{first.r.date}</span>
        <span>{last.r.date}</span>
      </div>
      {!line && (
        <p className="mt-2 text-xs">
          {group.comparable
            ? "Dots only. A line needs four unambiguous reports with distinct times."
            : "Dots only. Scan details are incomplete or ambiguous."}
        </p>
      )}
    </article>
  );
}
export function TrendOverview({
  reports,
  groups,
  range,
  name,
  open,
  inspect,
}: {
  reports: Report[];
  groups: TrendCohort[];
  range: TrendWindow;
  name: string;
  open: (p: TrendPoint) => void;
  inspect: (c: TrendCohort, bounds: Summary["bounds"]) => void;
}) {
  const data = useMemo(() => overviewData(reports, groups, range), [reports, groups, range]);
  const [limit, setLimit] = useState(6);
  const [error, setError] = useState(false);
  const description = `${data.total} reports in range · ${data.count} readings · ${data.series.length} groups`;
  const key =
    "Read left to right in report order. Each chart has its own scale. Red dots are outside limits. Different scan settings and references stay separate.";
  async function save(csv: boolean) {
    setError(false);
    try {
      if (csv) return download("Trend readings.csv", overviewCsv(name, data), "text/csv");
      const { renderToStaticMarkup } = await import("react-dom/server");
      const html = renderToStaticMarkup(
        <main>
          <h1>{name} · Trends</h1>
          <p>
            {description} · {data.missing} without chartable readings · {data.undated} undated ·{" "}
            {data.outside} outside range
          </p>
          <Volume data={data} />
          <p>{key}</p>
          {data.series.map((item, i) => (
            <Plot key={i} item={item} />
          ))}
        </main>,
      );
      download(
        "Trend charts.html",
        '<!doctype html><meta charset="utf-8"><title>Trend charts</title><style>body{font:15px system-ui;color:#163944;margin:auto;max-width:740px}article{break-inside:avoid;border-top:1px solid #ccc;padding:12px}section>div{display:flex;flex-wrap:wrap;gap:16px;text-align:center}section svg{display:block}span+span{float:right}</style>' +
          html,
        "text/html",
      );
    } catch {
      setError(true);
    }
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{description}</strong>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!data.total} onClick={() => void save(false)}>
            Save charts
          </Button>
          <Button variant="outline" disabled={!data.count} onClick={() => void save(true)}>
            Export readings CSV
          </Button>
        </div>
      </div>
      {error && <p role="alert">Export failed. Try a shorter date range.</p>}
      <p className="text-sm text-muted-foreground">
        {reports.length} saved for this scanner
        {data.outside > 0 && <> · {data.outside} outside range</>}
        {data.undated > 0 && <> · {data.undated} without a valid date</>}
        {data.missing > 0 && <> · {data.missing} in range without chartable readings</>}
      </p>
      {data.total > 0 && <Volume data={data} />}
      {data.count > 0 ? (
        <>
          <p className="text-sm">
            {key} Select a dot to open its report or use Details for the full table.
          </p>
          <div className="grid gap-4 lg:grid-cols-2 min-[1800px]:grid-cols-3">
            {data.series.slice(0, limit).map((item, i) => (
              <div key={i}>
                <Plot item={item} open={open} />
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  onClick={() => inspect(item.group, data.bounds)}
                >
                  Details · {label(item.group)}
                </Button>
              </div>
            ))}
          </div>
          {limit < data.series.length && (
            <Button variant="outline" onClick={() => setLimit(limit + 6)}>
              Show more charts ({data.series.length - limit} remaining)
            </Button>
          )}
        </>
      ) : (
        <p>No chartable readings for this scanner and date range.</p>
      )}
    </div>
  );
}
