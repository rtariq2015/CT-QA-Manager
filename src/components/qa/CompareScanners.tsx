import { scannerColors } from "@/lib/qa-scanner-colors";
import { useMemo, useState } from "react";
import { useQa } from "@/lib/qa-store";
import { isOutOfLimit, trendCohorts, type TrendWindow, type TrendCohort } from "@/lib/qa-data";
import { reportsForUnit } from "@/lib/qa-unit-views";
import { comparison } from "@/lib/qa-comparison";
import { unitDisplayName } from "@/lib/qa-unit-name";

export function CompareScanners({
  selected,
  range,
}: {
  selected: TrendCohort;
  range: TrendWindow;
}) {
  const { config, reports } = useQa();
  const [peer, setPeer] = useState("");
  const options = config.units.filter(
    (u) => u.id !== selected.unitId && u.model === selected.scanner && !u.provisional && !u.retired,
  );
  const target = options.find((u) => u.id === peer);
  const source = config.units.find((u) => u.id === selected.unitId);
  const pair = useMemo(() => {
    if (!target) return;
    const mine = reportsForUnit(reports, config, target.id, true);
    const matches = trendCohorts(mine, target.id, selected.scanner, selected.metric)
      .filter((c) => c.current)
      .map((c) => comparison(selected, c, range))
      .filter(Boolean);
    return matches.length === 1 ? matches[0] : undefined;
  }, [reports, config, target, selected, range]);
  return (
    <details className="rounded-lg border bg-card p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Compare scanners</summary>
      <p className="my-2 text-muted-foreground">
        Choose another scanner of the same model. Both series need matching techniques, units and
        printed limits, overlapping dates and at least four unambiguous reports each. The second
        scanner uses its current reference period.
      </p>
      {options.length ? (
        <select
          aria-label="Second scanner"
          className="h-10 max-w-full rounded-md border bg-background px-3"
          value={target?.id ?? ""}
          onChange={(e) => setPeer(e.target.value)}
        >
          <option value="">Choose a second scanner</option>
          {options.map((u) => (
            <option key={u.id} value={u.id}>
              {unitDisplayName(u, config.units)}
            </option>
          ))}
        </select>
      ) : (
        <p>No other active scanner of this model is configured.</p>
      )}
      {target && !pair && (
        <p role="status" className="mt-3">
          No matching series with enough comparable reports. Try a longer range or another
          measurement.
        </p>
      )}
      {pair && target && source && (
        <>
          <p className="my-3">
            Comparison window · {pair.start} – {pair.end} · Vertical scale {pair.low} to {pair.high}{" "}
            {pair.left[0]!.m.unit}. Dashed lines mark printed limits. References are shown
            separately.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {[pair.left, pair.right].map((points, i) => {
              const name = unitDisplayName(i ? target : source, config.units);
              const last = points.at(-1)!;
              const from = Date.parse(pair.start),
                to = Date.parse(pair.end) + 86400000;
              const y = (n: number) => 103 - (94 * (n - pair.low)) / (pair.high - pair.low);
              const x = (t: string) => 6 + (348 * (Date.parse(t + "Z") - from)) / (to - from);
              return (
                <figure key={i} className="min-w-0 rounded-md border p-3">
                  <figcaption className="font-semibold">
                    <span
                      aria-hidden
                      className="mr-2 inline-block size-3 rounded-full ring-1 ring-foreground/25"
                      style={{
                        backgroundColor: scannerColors(config.units).get((i ? target : source).id),
                      }}
                    />
                    {name}
                  </figcaption>
                  <p>
                    {last.r.date} · Latest {last.m.value} {last.m.unit}
                  </p>
                  <svg
                    viewBox="0 0 360 112"
                    role="img"
                    aria-label={name + " readings on the shared scale"}
                    className="my-2 w-full bg-muted/40"
                  >
                    {[last.m.lower, last.m.upper].map((limit) => (
                      <line
                        key={limit}
                        x1="6"
                        x2="354"
                        y1={y(limit)}
                        y2={y(limit)}
                        stroke="var(--destructive)"
                        strokeDasharray="4 4"
                      />
                    ))}
                    <polyline
                      points={points.map((p) => x(p.timestamp) + "," + y(p.m.value)).join(" ")}
                      stroke="var(--primary)"
                      strokeWidth="2"
                      fill="none"
                    />
                    {points.map((p, j) => (
                      <circle
                        key={j}
                        cx={x(p.timestamp)}
                        cy={y(p.m.value)}
                        r="3"
                        fill={isOutOfLimit(p.m) ? "var(--destructive)" : "var(--primary)"}
                      >
                        <title>
                          {p.r.date} {p.r.time} · {p.m.value} {p.m.unit}
                        </title>
                      </circle>
                    ))}
                  </svg>
                  <p>
                    {points.length} readings · {points.filter((p) => isOutOfLimit(p.m)).length}{" "}
                    outside limits
                  </p>
                  <p className="text-muted-foreground">
                    Baseline {last.m.baseline} {last.m.unit} · {last.m.referenceDate}
                  </p>
                </figure>
              );
            })}
          </div>
        </>
      )}
    </details>
  );
}
