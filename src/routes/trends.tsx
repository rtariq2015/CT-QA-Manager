import { strongestPrintedStatus } from "@/lib/qa-report-status";
import { TrendOverview } from "@/components/qa/TrendOverview";
import { trendDetails } from "@/lib/qa-trend-details";
import { CompareScanners } from "@/components/qa/CompareScanners";
import { UnitFilter } from "@/components/qa/UnitFilter";
import { unitFilter, reportsForUnit, defaultUnit } from "@/lib/qa-unit-views";
import { Button } from "@/components/ui/button";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { METRICS, trendCohorts, isOutOfLimit, type MetricId } from "@/lib/qa-data";
import { useQa } from "@/lib/qa-store";
import { PageHeader, Pill } from "@/components/qa/ui";
import { ReportPreview } from "@/components/qa/ReportPreview";
import { cn } from "@/lib/utils";

type TrendSearch = {
  unit?: string | undefined;
  metric?: MetricId | undefined;
};

export const Route = createFileRoute("/trends")({
  validateSearch: (search): TrendSearch => ({
    unit: unitFilter(search["unit"]),
    metric: METRICS.find(({ id }) => id === search["metric"])?.id,
  }),
  head: () => ({
    meta: [
      { title: "Trends — CT QA Manager" },
      {
        name: "description",
        content:
          "Chart water CT value, noise, MTF, CTDI Air and every Siemens constancy test with limits and baseline drift.",
      },
      { property: "og:title", content: "Trends — CT QA Manager" },
      {
        property: "og:description",
        content: "Every Siemens CT constancy measurement charted with limits.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Trends,
});

const RANGES = [
  { l: "7 days", d: 7 },
  { l: "30 days", d: 30 },
  { l: "90 days", d: 90 },
  { l: "1 year", d: 365 },
  { l: "2 years", d: 730 },
  { l: "All history", d: -1 },
  { l: "Custom", d: 0 },
];

function Trends() {
  const { reports: allReports, config } = useQa();
  const unit = defaultUnit(Route.useSearch().unit, config);
  const reports = useMemo(
    () => reportsForUnit(allReports, config, unit, true),
    [allReports, config, unit],
  );
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const scanner = config.units.find((u) => u.id === unit)?.model ?? "flash";
  const metric = search.metric ?? "noise";
  const overview = !search.metric;
  const linked = useLocation({ select: ({ state }) => state });
  const [range, setRange] = useState(365);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [picked, setPicked] = useState<{
    reportId: string;
    page: number;
    ordinal: number;
    scope: string;
    cohort: string;
    episode: string;
  } | null>(null);
  const groups = useMemo(
    () => (unit ? trendCohorts(reports, unit, scanner) : []),
    [reports, unit, scanner],
  );
  const cohorts = useMemo(() => groups.filter((c) => c.metric === metric), [groups, metric]);
  const scope = JSON.stringify([
    unit,
    scanner,
    metric,
    linked.qaTrendCohort,
    linked.qaTrendEpisode,
    linked.qaTrendContext,
  ]);
  const [choice, setChoice] = useState<{ scope: string; key: string }>();
  const keyFor = (c: (typeof cohorts)[number]) => JSON.stringify([c.id, c.episode]);
  const fromHistory =
    linked.qaTrendCohort && linked.qaTrendEpisode
      ? cohorts.filter((c) => c.id === linked.qaTrendCohort && c.episode === linked.qaTrendEpisode)
      : linked.qaTrendContext
        ? cohorts.filter((c) => c.context === linked.qaTrendContext)
        : cohorts;
  const selected =
    choice?.scope === scope
      ? cohorts.find((c) => keyFor(c) === choice.key)
      : fromHistory.length === 1
        ? fromHistory[0]
        : undefined;
  const valid = range !== 0 || Boolean(start && end && start <= end);
  const windowRange = useMemo(
    () => (range === -1 ? { start: "0001-01-01", end: "9999-12-31" } : range || { start, end }),
    [range, start, end],
  );
  const detailCohort = !overview && valid ? selected : undefined;
  const { points, watch, evidence, chartPoints, out, conflictingLatest, printedLimits } = useMemo(
    () => trendDetails(detailCohort, windowRange),
    [detailCohort, windowRange],
  );
  const pickedPoint =
    picked?.scope === scope &&
    picked.cohort === selected?.id &&
    picked.episode === selected?.episode
      ? points.find(
          (p) =>
            p.r.id === picked.reportId && p.ordinal === picked.ordinal && p.m.page === picked.page,
        )
      : undefined;
  const pickReading = (p: (typeof points)[number]) => {
    if (selected)
      setPicked({
        reportId: p.r.id,
        page: p.m.page,
        ordinal: p.ordinal,
        scope,
        cohort: selected.id,
        episode: selected.episode,
      });
  };
  const last = points.at(-1)?.m;
  const previous = evidence?.sufficient ? evidence.samples.at(-2) : undefined;
  const change =
    previous && last && previous.m.unit === last.unit ? last.value - previous.m.value : undefined;
  const [limited, setLimited] = useState<string>();
  const tableScope = JSON.stringify([scope, selected?.id, selected?.episode, windowRange]);
  const onlyOut = limited === tableScope && out.length > 0;
  const choose = (next: TrendSearch) => {
    setChoice(undefined);
    setPicked(null);
    void navigate({ search: (previous) => ({ ...previous, ...next }), state: {}, replace: true });
  };
  const info = METRICS.find((m) => m.id === metric);
  if (!info) return null;

  return (
    <div className="qa-page">
      <UnitFilter
        required
        value={unit}
        onChange={(unit) => {
          setPicked(null);
          void navigate({ search: (current) => ({ ...current, unit }), state: {} });
        }}
      />
      <PageHeader
        eyebrow={overview ? "Trends" : `Trends · ${info.frequency}`}
        title={overview ? "Scanner overview" : info.label}
      >
        <div className="flex flex-wrap gap-1">
          {RANGES.map((x) => (
            <Button
              variant="outline"
              key={x.d}
              aria-pressed={range === x.d}
              onClick={() => {
                setRange(x.d);
                setPicked(null);
              }}
              className={cn(
                "rounded-md border px-3 py-1.5 text-sm",
                range === x.d ? "border-primary bg-accent" : "bg-card hover:bg-muted",
              )}
            >
              {x.l}
            </Button>
          ))}
        </div>
      </PageHeader>
      {range === 0 ? (
        <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
          <label>
            From{" "}
            <input
              type="date"
              className="rounded border bg-card p-2"
              value={start}
              onChange={(e) => {
                setStart(e.target.value);
                setPicked(null);
              }}
            />
          </label>
          <label>
            Through{" "}
            <input
              type="date"
              className="rounded border bg-card p-2"
              value={end}
              onChange={(e) => {
                setEnd(e.target.value);
                setPicked(null);
              }}
            />
          </label>
          {!valid && (
            <span role="status">Choose both dates with the start on or before the end.</span>
          )}
        </div>
      ) : (
        <p className="mb-3 text-sm text-muted-foreground">
          {range === -1
            ? "Showing all dated history."
            : overview
              ? "Ranges end on this scanner’s latest report."
              : "Ranges end on the latest reading in the selected series."}
        </p>
      )}

      <div className="mb-4 flex flex-wrap gap-2">
        <Button
          variant={overview ? "default" : "outline"}
          onClick={() => choose({ metric: undefined })}
        >
          Overview
        </Button>
        <Button variant={!overview ? "default" : "outline"} onClick={() => choose({ metric })}>
          Measurement details
        </Button>
      </div>
      {overview ? (
        valid && (
          <TrendOverview
            key={JSON.stringify([unit, windowRange])}
            reports={reports}
            groups={groups}
            range={windowRange}
            name={config.units.find((u) => u.id === unit)?.name ?? "Scanner"}
            open={(p) =>
              void navigate({
                to: "/reports",
                search: { unit, date: p.r.date, view: "list" },
                state: { qaReportId: p.r.id, qaReportPage: p.m.page },
              })
            }
            inspect={(c, bounds) => {
              if (range > 0) {
                setRange(0);
                setStart(bounds.start);
                setEnd(bounds.end);
              }
              setChoice(undefined);
              setPicked(null);
              void navigate({
                search: { unit, metric: c.metric },
                state: { qaTrendCohort: c.id, qaTrendEpisode: c.episode },
              });
            }}
          />
        )
      ) : (
        <section className="min-w-0 space-y-4">
          <div className="grid gap-2 sm:grid-cols-[minmax(8rem,1fr)_minmax(10rem,2fr)]">
            <select
              aria-label="Measurement"
              value={metric}
              onChange={(e) =>
                choose({ metric: METRICS.find(({ id }) => id === e.target.value)?.id })
              }
              className="h-10 min-w-0 rounded-md border bg-card px-2 text-sm"
            >
              {(["Daily", "Monthly"] as const).map((frequency) => (
                <optgroup key={frequency} label={frequency}>
                  {METRICS.filter((item) => item.frequency === frequency).map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <select
              aria-label="Comparable readings"
              value={selected ? keyFor(selected) : ""}
              onChange={(e) => {
                setChoice({ scope, key: e.target.value });
                setPicked(null);
              }}
              className="h-10 min-w-0 rounded-md border bg-card px-2 text-sm"
            >
              <option value="">Choose which readings to compare</option>
              {cohorts.map((c) => (
                <option key={keyFor(c)} value={keyFor(c)}>
                  {c.label} · from {c.points[0]?.r.date} {c.points[0]?.r.time}
                  {c.comparable ? "" : " · Cannot be compared"}
                </option>
              ))}
            </select>
          </div>
          {!selected && (
            <p role="status">
              {cohorts.length
                ? "These readings differ in scan mode, limits or reference, so they are kept apart. Choose which to compare."
                : unit
                  ? "No readings of this test for this scanner."
                  : "Choose a scanner to see its trends."}
            </p>
          )}
          {selected && valid && !points.length && (
            <p role="status">No readings in this date range.</p>
          )}
          {selected && points.length > 0 && (
            <>
              <div className="rounded-lg border bg-muted/40 p-3 text-sm">
                <p className="font-semibold">{selected.label}</p>
                <div className="my-1 flex flex-wrap gap-x-3">
                  <span>
                    {points.length} {points.length === 1 ? "reading" : "readings"} from{" "}
                    {evidence?.reportCount ?? 0}{" "}
                    {evidence?.reportCount === 1 ? "report" : "reports"}
                  </span>
                  {points.length > 0 && (
                    <span>
                      First to last reading · {points[0]?.r.date} – {points.at(-1)?.r.date}
                    </span>
                  )}
                </div>
                <p role="status" className="text-muted-foreground">
                  {evidence?.sufficient
                    ? "Enough comparable reports to show a direction. This is not a clinical assessment."
                    : "Not enough comparable reports to show a direction. At least 4 are needed."}
                </p>
              </div>
              {change !== undefined && previous && last && (
                <p className="rounded-lg bg-muted/60 px-4 py-3 text-sm">
                  <strong>Since the previous comparable report</strong> · {previous.r.date}{" "}
                  {previous.r.time.slice(0, 5)} · {previous.m.value} → {last.value} {last.unit} (
                  {change === 0
                    ? "unchanged"
                    : (change > 0 ? "+" : "") + Number(change.toPrecision(5))}
                  ). Check printed limits and the original reports before interpreting a change.
                </p>
              )}
              {watch && (
                <div className="rounded-lg border border-warn/60 bg-card p-3 text-sm">
                  <strong>Trend watch · {watch.direction}</strong>
                  <p>
                    Four consecutive comparable reports moved toward the{" "}
                    {watch.direction === "rising" ? "upper" : "lower"} printed limit of{" "}
                    {watch.limit} {watch.unit}.
                  </p>
                  <p className="font-mono">
                    {watch.values.join(" → ")} {watch.unit}
                  </p>
                  <p>
                    All four readings are within their printed limits. This pattern does not change
                    the report results.
                  </p>
                </div>
              )}
              <CompareScanners key={tableScope} selected={selected} range={windowRange} />
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Card
                  label="Latest"
                  value={
                    conflictingLatest
                      ? "Multiple values at the same time"
                      : last
                        ? `${last.value} ${last.unit}`
                        : "—"
                  }
                  tone={conflictingLatest ? "warn" : undefined}
                />
                <Card label="Limits" value={last ? `${last.lower} … ${last.upper}` : "—"} />
                <Card
                  label="Out of limit"
                  value={String(out.length)}
                  tone={out.length ? "bad" : undefined}
                />
                <Card
                  label="Distance from baseline (last 10)"
                  value={
                    evidence?.offset !== undefined
                      ? `${Math.round(evidence.offset * 100)}% of half the limit range · ${evidence.contributors} reports`
                      : "Not shown: baseline unclear"
                  }
                  tone={
                    evidence?.offset !== undefined && evidence.offset > 0.5 ? "warn" : undefined
                  }
                />
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                <span className="inline-flex items-center gap-2">
                  <span aria-hidden className="w-6 border-t-2 border-primary" />
                  Reading
                </span>
                <span className="inline-flex items-center gap-2">
                  <span aria-hidden className="w-6 border-t-2 border-dashed border-destructive" />
                  {printedLimits ? "Printed limits" : "Limits · source unconfirmed"}
                </span>
                <span className="inline-flex items-center gap-2">
                  <span aria-hidden className="size-2.5 rounded-full bg-destructive" />
                  Outside limits
                </span>
                {selected.comparable && last && last.baseline !== null && (
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden
                      className="w-6 border-t-2 border-dashed border-muted-foreground"
                    />
                    Baseline
                  </span>
                )}
              </div>
              <div className="h-[clamp(20rem,43vh,38rem)] rounded-lg border bg-card p-3">
                {points.length === 0 ? (
                  <div className="grid h-full place-items-center text-muted-foreground">
                    No readings in this period
                  </div>
                ) : (
                  <ResponsiveContainer>
                    <LineChart
                      data={chartPoints}
                      onClick={(e) => {
                        const p = points[e?.activeTooltipIndex ?? -1];
                        if (p) pickReading(p);
                      }}
                    >
                      <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                      <XAxis
                        dataKey="date"
                        tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                        minTickGap={40}
                      />
                      <YAxis
                        tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                        domain={["auto", "auto"]}
                        width={56}
                      />
                      {selected?.comparable && last && last.baseline !== null && (
                        <ReferenceLine
                          y={last.baseline}
                          stroke="var(--muted-foreground)"
                          strokeDasharray="4 4"
                          label={{
                            value: "baseline",
                            fill: "var(--muted-foreground)",
                            fontSize: 11,
                            position: "insideTopRight",
                          }}
                        />
                      )}
                      <Line
                        dataKey="upper"
                        name="Upper limit"
                        stroke="var(--destructive)"
                        strokeDasharray="4 4"
                        dot={false}
                        isAnimationActive={false}
                      />
                      <Line
                        dataKey="lower"
                        name="Lower limit"
                        stroke="var(--destructive)"
                        strokeDasharray="4 4"
                        dot={false}
                        isAnimationActive={false}
                      />
                      <Tooltip
                        contentStyle={{
                          background: "var(--popover)",
                          border: "1px solid var(--border)",
                          borderRadius: 6,
                        }}
                        formatter={(v: number, name: string) => [
                          `${v} ${last?.unit ?? info.unit}`,
                          name,
                        ]}
                      />
                      <Line
                        type="linear"
                        dataKey="value"
                        name={info.label}
                        stroke="var(--primary)"
                        strokeWidth={evidence?.sufficient ? 1.5 : 0}
                        isAnimationActive={false}
                        dot={(p: {
                          cx?: number;
                          cy?: number;
                          index?: number;
                          payload?: { value: number; lower: number; upper: number };
                        }) => {
                          const bad = p.payload && isOutOfLimit(p.payload);
                          return (
                            <circle
                              key={p.index}
                              cx={p.cx}
                              cy={p.cy}
                              r={bad ? 5 : points.length > 120 ? 2 : 2.5}
                              fill={bad ? "var(--destructive)" : "var(--primary)"}
                            />
                          );
                        }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>
              <p className="text-sm text-muted-foreground">{info.note}.</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Original readings</h2>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!out.length}
                  aria-pressed={onlyOut}
                  onClick={() => setLimited(onlyOut ? undefined : tableScope)}
                >
                  {onlyOut ? "Show all readings" : "Outside limits only (" + out.length + ")"}
                </Button>
              </div>
              <div className="max-h-80 overflow-auto rounded-lg border">
                <table
                  aria-label="Original trend readings"
                  className="w-full min-w-[44rem] text-left text-sm [&_td]:p-2 [&_th]:p-2"
                >
                  <caption className="p-2 text-left text-muted-foreground">
                    {onlyOut
                      ? "Table filtered to readings outside limits. The chart still shows all readings."
                      : "All readings in this selection."}
                  </caption>
                  <thead className="sticky top-0 bg-muted">
                    <tr>
                      <th>Report</th>
                      <th>Printed date/time</th>
                      <th>Page / reading</th>
                      <th>Value / limits</th>
                      <th>Printed result</th>
                      <th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(onlyOut ? out : points).map((p) => (
                      <tr
                        className={cn(
                          "border-t",
                          isOutOfLimit(p.m) && "bg-destructive/5",
                          pickedPoint === p && "bg-accent",
                        )}
                        key={JSON.stringify([p.input, p.r.id, p.ordinal])}
                      >
                        <td className="max-w-48 break-all">{p.r.id}</td>
                        <td>
                          {p.r.date} {p.r.time}
                        </td>
                        <td>
                          {p.m.page} / {p.ordinal + 1}
                        </td>
                        <td>
                          {p.m.value} {p.m.unit} / {p.m.lower} … {p.m.upper}
                          {isOutOfLimit(p.m) ? " · Out of limit" : ""}
                        </td>
                        <td>
                          {strongestPrintedStatus(p.r)}
                          {p.r.extractionIncomplete ? " · Incomplete extraction" : ""}
                        </td>
                        <td>
                          <Button
                            variant="outline"
                            aria-label={`Open ${p.r.id} reading ${p.ordinal + 1}`}
                            onClick={() => pickReading(p)}
                          >
                            Open
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pickedPoint && (
                <div>
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <Pill tone="muted">{pickedPoint.r.fileName}</Pill>
                    <span className="text-sm text-muted-foreground">page {pickedPoint.m.page}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void navigate({
                          to: "/reports",
                          search: { unit, date: pickedPoint.r.date, view: "list" },
                          state: { qaReportId: pickedPoint.r.id, qaReportPage: pickedPoint.m.page },
                        })
                      }
                    >
                      Open in Reports
                    </Button>
                  </div>
                  <ReportPreview
                    key={pickedPoint.r.id}
                    report={pickedPoint.r}
                    highlightPage={pickedPoint.m.page}
                  />
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function Card({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "bad" | "warn" | undefined;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border bg-card p-4",
        tone === "bad" && "border-destructive/40",
        tone === "warn" && "border-warn/60",
      )}
    >
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={cn("font-mono text-xl", tone === "bad" && "text-destructive")}>{value}</p>
    </div>
  );
}
