import { scannerColors } from "@/lib/qa-scanner-colors";
import { useContext, useEffect } from "react";
import { ScannerSelection } from "@/lib/qa-scanner-selection";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { ScannerDot } from "./ui";
import { SCANNERS, type ScannerId } from "@/lib/qa-data";
import { useQa } from "@/lib/qa-store";
export function UnitFilter({
  value,
  onChange,
  required = false,
  counts,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  required?: boolean;
  /** Reports waiting per scanner; `legacy` holds those with no scanner. */
  counts?: Record<string, number>;
}) {
  const { config } = useQa();
  const colors = scannerColors(config.units);
  const total = Object.values(counts ?? {}).reduce((sum, n) => sum + n, 0);
  const invalid = value && value !== "legacy" && !config.units.some((u) => u.id === value);
  const remember = useContext(ScannerSelection);
  useEffect(() => {
    remember?.(invalid || value === "legacy" ? undefined : value);
  }, [remember, invalid, value]);
  function choice(id: string, label: string, title?: string, model?: ScannerId) {
    const selected = (value ?? "") === id;
    return (
      <button
        key={id}
        type="button"
        value={id}
        aria-pressed={selected}
        title={title}
        onClick={() => {
          if (!selected) onChange(id || undefined);
        }}
        className={`inline-flex min-h-10 max-w-full items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
          selected ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted"
        }`}
      >
        {model && (
          <ScannerDot
            id={model}
            color={colors.get(id)}
            className={selected ? "ring-1 ring-primary-foreground" : ""}
          />
        )}
        <span className="break-words min-w-0">{label}</span>
        {counts && (
          <span
            className={
              (id ? counts[id] : total)
                ? "rounded bg-foreground/10 px-1.5 text-xs tabular-nums"
                : "sr-only"
            }
          >
            {id ? (counts[id] ?? 0) : total}
          </span>
        )}
      </button>
    );
  }
  return (
    <div role="group" aria-label="Scanner" className="mb-3 flex flex-wrap items-center gap-1.5">
      {!required && choice("", "All scanners")}
      {config.units.map((u) => {
        const label = unitDisplayName(u, config.units) + (u.retired ? " · retired" : "");
        const model = SCANNERS.find((model) => model.id === u.model)?.name ?? "unknown model";
        return choice(u.id, label, label + " · " + model, u.model);
      })}
      {!required && choice("legacy", "Unmatched", "Not matched to a scanner")}
      {invalid && <span>Unknown scanner — no results</span>}
      {required && (!value || value === "legacy") && <span>Choose a scanner</span>}
    </div>
  );
}
