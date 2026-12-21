import { unitDisplayName } from "@/lib/qa-unit-name";
import { SCANNERS } from "@/lib/qa-data";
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
  const count = (id: string) => (counts ? ` (${counts[id] ?? 0})` : "");
  const total = Object.values(counts ?? {}).reduce((sum, value) => sum + value, 0);
  const invalid = value && value !== "legacy" && !config.units.some((u) => u.id === value);
  return (
    <label className="mb-3 inline-flex max-w-full flex-wrap items-center gap-2 text-sm">
      Scanner
      <select
        aria-label="Scanner"
        className="h-10 min-w-0 max-w-full rounded border bg-card px-2"
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        {(!required || !value) && (
          <option value="">
            {required ? "Choose a scanner" : "All scanners"}
            {counts ? ` (${total})` : ""}
          </option>
        )}
        {required && value === "legacy" && (
          <option value="legacy" disabled>
            Choose a scanner for this view
          </option>
        )}
        {!required && <option value="legacy">Not matched to a scanner{count("legacy")}</option>}
        {invalid && <option value={value}>Unknown scanner — no results</option>}
        {config.units.map((u) => (
          <option key={u.id} value={u.id}>
            {unitDisplayName(u, config.units)} ·{" "}
            {SCANNERS.find((model) => model.id === u.model)?.name ?? "unknown model"}
            {u.retired ? " · retired" : ""}
            {count(u.id)}
          </option>
        ))}
      </select>
    </label>
  );
}
