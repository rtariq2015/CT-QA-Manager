import { useState } from "react";
import { scannerColors, swatches } from "@/lib/qa-scanner-colors";
import type { ScannerUnit } from "@/lib/qa-settings";

export function ScannerColorPicker({
  unit,
  units,
  onChoose,
}: {
  unit: ScannerUnit;
  units: ScannerUnit[];
  onChoose: (color: string) => void;
}) {
  const [conflict, setConflict] = useState("");
  const colors = scannerColors(units);
  const current = colors.get(unit.id)!;
  const used = new Map(
    units
      .filter((u) => u.id !== unit.id)
      .map((u) => [colors.get(u.id), u.name || "another scanner"]),
  );
  function pick(color: string) {
    const owner = used.get(color);
    setConflict(owner ? "This color belongs to " + owner + ". Choose another color." : "");
    if (!owner && color !== current) onChoose(color);
  }
  return (
    <fieldset className="rounded-lg border bg-muted/20 p-3">
      <legend className="px-1 text-sm font-medium">Scanner color</legend>
      <div className="flex flex-wrap items-center gap-2">
        {Object.entries(swatches).map(([label, color]) => {
          const owner = used.get(color);
          const selected = current === color;
          const title = owner ? label + " · Used by " + owner : label;
          return (
            <button
              type="button"
              key={color}
              aria-label={title}
              title={title}
              aria-pressed={selected}
              disabled={!!owner}
              onClick={() => pick(color)}
              className={
                "grid size-7 place-items-center rounded-full border border-foreground/20 disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-offset-4 " +
                (selected ? "ring-2 ring-foreground ring-offset-2 ring-offset-card" : "")
              }
              style={{ backgroundColor: color }}
            >
              {selected && <span aria-hidden className="size-2 rounded-full bg-white shadow" />}
            </button>
          );
        })}
        <label className="ml-1 inline-flex items-center gap-2 text-sm">
          <input
            type="color"
            value={current}
            className="h-8 w-10 cursor-pointer rounded border bg-card"
            onChange={(e) => pick(e.currentTarget.value.toLowerCase())}
          />
          Custom color
        </label>
        <span className="font-mono text-xs uppercase">{current}</span>
      </div>
      {conflict && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {conflict}
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Dimmed colors are in use. Save settings to keep this color with the scanner.
      </p>
    </fieldset>
  );
}
