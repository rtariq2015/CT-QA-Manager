import { UnitFilter } from "@/components/qa/UnitFilter";
import { unitFilter, reportsForUnit } from "@/lib/qa-unit-views";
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
import {
  METRICS,
  SCANNERS,
  trendCohorts,
  trendEvidence,
  trendRange,
  isOutOfLimit,
  type MetricId,
  type ScannerId,
} from "@/lib/qa-data";
import { useQa } from "@/lib/qa-store";
import { PageHeader, Pill } from "@/components/qa/ui";
import { scannerFilter } from "@/lib/qa-route-filters";
import { ReportPreview } from "@/components/qa/ReportPreview";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { cn } from "@/lib/utils";

type TrendSearch = {
  unit?: string | undefined;
  scanner?: ScannerId | undefined;
  metric?: MetricId | undefined;
};

export const Route = createFileRoute("/trends")({
  validateSearch: (search): TrendSearch => ({
    unit: unitFilter(search["unit"]),
    scanner: scannerFilter(search["scanner"]),
    metric: METRICS.find(({ id }) => id === search["metric"])?.id,
  }),
  head: () => ({
    meta: [
      { title: "Trends — CT QA Manager Companion" },
      {
        name: "description",
        content:
          "Chart water CT value, noise, MTF, CTDI Air and every Siemens constancy test with limits and baseline drift.",
      },
      { property: "og:title", content: "Trends — CT QA Manager Companion" },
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
  { l: "3 months", d: 90 },
  { l: "1 year", d: 365 },
  { l: "2 years", d: 730 },
];

function Trends() {
  const { reports: allReports, config } = useQa();
  const unit = Route.useSearch().unit;
  const reports = reportsForUnit(allReports, config, unit, true);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const scanner = config.units.find((u) => u.id === unit)?.model ?? search.scanner ?? "flash";
  const metric = search.metric ?? "noise";
  const linked = useLocation({ select: ({ state }) => state });
  const [range, setRange] = useState(365);
  const [picked, setPicked] = useState<{
    reportId: string;
    page: number;
    ordinal: number;
    scope: string;
    cohort: string;
    episode: string;
  } | null>(null);
  const cohorts = useMemo(
    () => (unit ? trendCohorts(reports, unit, scanner).filter((c) => c.metric === metric) : []),
    [reports, unit, scanner, metric],
  );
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
  const points = selected ? trendRange(selected, range) : [];
  const evidence = selected ? trendEvidence(selected, points) : undefined;
  const chartPoints = points.map((p) => ({ ...p.m, date: p.r.date }));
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
  const out = points.filter((p) => isOutOfLimit(p.m));
  const unitRecord = config.units.find((u) => u.id === unit);
  const choose = (next: TrendSearch) => {
    setChoice(undefined);
    setPicked(null);
    void navigate({ search: (previous) => ({ ...previous, ...next }), state: {}, replace: true });
  };
  const info = METRICS.find((m) => m.id === metric);
  if (!info) return null;

  return (
    <div className="mx-auto max-w-7xl">
      <UnitFilter
        required
        value={unit}
        onChange={(unit) => void navigate({ search: (current) => ({ ...current, unit }) })}
      />
      {unitRecord && (
        <p>
          {unitDisplayName(unitRecord, config.units)} · Saved root: {unitRecord.archiveRoot}
        </p>
      )}
      <PageHeader eyebrow={`Trends · ${info.frequency}`} title={info.label}>
        <div className="flex gap-1">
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

      <section className="min-w-0 space-y-4">
        <div className="grid gap-2 sm:grid-cols-[minmax(6rem,1fr)_minmax(8rem,1.5fr)_minmax(10rem,2fr)]">
          <select
            aria-label="Scanner"
            value={scanner}
            onChange={(e) => choose({ scanner: scannerFilter(e.target.value) })}
            className="h-10 min-w-0 rounded-md border bg-card px-2 text-sm"
          >
            {SCANNERS.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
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
            aria-label="Comparable cohort and reference episode"
            value={selected ? keyFor(selected) : ""}
            onChange={(e) => {
              setChoice({ scope, key: e.target.value });
              setPicked(null);
            }}
            className="h-10 min-w-0 rounded-md border bg-card px-2 text-sm"
          >
            <option value="">Choose comparable evidence</option>
            {cohorts.map((c) => (
              <option key={keyFor(c)} value={keyFor(c)}>
                {c.label} · episode {c.points[0]?.r.date} {c.points[0]?.r.time} ·{" "}
                {c.points[0]?.r.id}
                {c.comparable ? "" : " · Unconnected evidence"}
              </option>
            ))}
          </select>
        </div>
        {!selected && (
          <p role="status">
            {cohorts.length
              ? "Choose a cohort and episode; context alone may match several series."
              : "No comparable evidence for this physical scanner and test."}
          </p>
        )}
        {selected && <p>{selected.label}</p>}
        <p>
          {points.length} readings · {evidence?.reportCount ?? 0} distinct reports
        </p>
        <p role="status">
          {evidence?.sufficient
            ? "Four or more distinct, comparable reports available; directional evidence is not a clinical assessment."
            : "Insufficient comparable evidence for a directional summary."}
        </p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Card label="Latest" value={last ? `${last.value} ${last.unit}` : "—"} />
          <Card label="Limits" value={last ? `${last.lower} … ${last.upper}` : "—"} />
          <Card
            label="Out of limit"
            value={String(out.length)}
            tone={out.length ? "bad" : undefined}
          />
          <Card
            label="Reference offset (reading-weighted, last 10)"
            value={
              evidence?.offset !== undefined
                ? `${Math.round(evidence.offset * 100)}% of band · ${evidence.contributors} readings / ${evidence.contributors} reports`
                : "Withheld: reference or multiplicity uncertain"
            }
            tone={evidence?.offset !== undefined && evidence.offset > 0.5 ? "warn" : undefined}
          />
        </div>
        <div className="h-[380px] rounded-lg border bg-card p-3">
          {points.length === 0 ? (
            <div className="grid h-full place-items-center text-muted-foreground">
              No readings for this test on this scanner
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
                  formatter={(v: number) => [`${v} ${last?.unit ?? info.unit}`, info.label]}
                />
                <Line
                  type="linear"
                  dataKey="value"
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
                        r={bad ? 5 : points.length > 120 ? 0 : 2.5}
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
        <table aria-label="Original trend readings" className="w-full text-sm">
          <caption>
            All readings in this selection; original report evidence remains unchanged.
          </caption>
          <thead>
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
            {points.map((p) => (
              <tr key={JSON.stringify([p.input, p.r.id, p.ordinal])}>
                <td>{p.r.id}</td>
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
                  {p.r.printedStatus ?? "Unknown"}
                  {p.r.extractionIncomplete ? " · Incomplete extraction" : ""}
                </td>
                <td>
                  <Button variant="outline" onClick={() => pickReading(p)}>
                    Open {p.r.id} reading {p.ordinal + 1}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {pickedPoint && (
          <div>
            <div className="mb-2 flex items-center gap-2">
              <Pill tone="muted">{pickedPoint.r.fileName}</Pill>
              <span className="text-sm text-muted-foreground">page {pickedPoint.m.page}</span>
            </div>
            <ReportPreview
              key={pickedPoint.r.id}
              report={pickedPoint.r}
              highlightPage={pickedPoint.m.page}
            />
          </div>
        )}
      </section>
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
