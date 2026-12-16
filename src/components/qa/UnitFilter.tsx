import { unitDisplayName } from "@/lib/qa-unit-name";
import { useQa } from "@/lib/qa-store";
export function UnitFilter({
  value,
  onChange,
  required = false,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  required?: boolean;
}) {
  const { config } = useQa();
  const invalid = value && value !== "legacy" && !config.units.some((u) => u.id === value);
  return (
    <label className="mb-3 inline-flex flex-wrap items-center gap-2 text-sm">
      Physical scanner
      <select
        aria-label="Physical scanner"
        className="h-10 rounded border bg-card px-2"
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">
          {required ? "Choose a physical scanner" : "All units and legacy history"}
        </option>
        {!required && <option value="legacy">Legacy / unassigned</option>}
        {invalid && <option value={value}>Unknown scanner — no results</option>}
        {config.units.map((u) => (
          <option key={u.id} value={u.id}>
            {unitDisplayName(u, config.units)} · {u.model ?? "unknown model"}
            {u.retired ? " · retired" : ""}
          </option>
        ))}
      </select>
      {required && !value && (
        <span className="text-muted-foreground">
          Legacy or combined model history cannot establish a physical scanner's completion or
          trend.
        </span>
      )}
    </label>
  );
}
