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
import {
  METRICS,
  trendCohorts,
  trendEvidence,
  trendRange,
  isOutOfLimit,
  type MetricId,
} from "@/lib/qa-data";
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
  { l: "3 months", d: 90 },
  { l: "1 year", d: 365 },
  { l: "2 years", d: 730 },
];

function Trends() {
  const { reports: allReports, config } = useQa();
  const unit = defaultUnit(Route.useSearch().unit, config);
  const reports = reportsForUnit(allReports, config, unit, true);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const scanner = config.units.find((u) => u.id === unit)?.model ?? "flash";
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
    () => (unit ? trendCohorts(reports, unit, scanner, metric) : []),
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
        onChange={(unit) => {
          setPicked(null);
          void navigate({ search: (current) => ({ ...current, unit }), state: {} });
        }}
      />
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
        {selected && (
          <>
            <p>{selected.label}</p>
            <p>
              {points.length} readings from {evidence?.reportCount ?? 0} reports
            </p>
            <p role="status">
              {evidence?.sufficient
                ? "Enough comparable reports to show a direction. This is not a clinical assessment."
                : "Not enough comparable reports to show a direction. At least 4 are needed."}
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
                label="Distance from baseline (last 10)"
                value={
                  evidence?.offset !== undefined
                    ? `${Math.round(evidence.offset * 100)}% of half the limit range · ${evidence.contributors} reports`
                    : "Not shown: baseline unclear"
                }
                tone={evidence?.offset !== undefined && evidence.offset > 0.5 ? "warn" : undefined}
              />
            </div>
            <div className="h-[380px] rounded-lg border bg-card p-3">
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
              <caption>All readings in this selection, as printed in the reports.</caption>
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
