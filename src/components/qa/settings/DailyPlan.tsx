import { useState } from "react";
import type { ScannerUnit } from "@/lib/qa-settings";
import { inp } from "./styles";
type Plan = NonNullable<ScannerUnit["dailyPlan"]>;
export function DailyPlan({ unit, onChange }: { unit: ScannerUnit; onChange: (p: Plan) => void }) {
  const plan = unit.dailyPlan ?? { mode: "default", excluded: [] };
  const [date, setDate] = useState("");
  return (
    <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">
        Daily QA schedule ·{" "}
        {
          {
            default: "Use general settings",
            every: "Every day",
            weekdays: "Weekdays",
            weekends: "Weekends",
            off: "Paused",
          }[plan.mode]
        }{" "}
        {plan.excluded.length > 0 && " · " + plan.excluded.length + " days excluded"}
      </summary>
      <p className="my-2 text-muted-foreground">
        Changes to expected days start today. Earlier schedules stay in place. Exclusions apply to
        the dates you select. Pausing removes daily expectations only. Reports and alerts remain
        visible, and folder checks continue.
      </p>
      {unit.dailyHistory?.length ? (
        <details className="mb-3">
          <summary className="cursor-pointer">Previous schedules</summary>
          {unit.dailyHistory.map(({ before, mode }, i, rows) => (
            <p key={before}>
              {i > 0 ? "From " + rows[i - 1]!.before + " until" : "Before"} {before} ·{" "}
              {
                { off: "Paused", every: "Every day", weekdays: "Weekdays", weekends: "Weekends" }[
                  mode
                ]
              }
            </p>
          ))}
        </details>
      ) : null}
      <div className="flex flex-wrap items-end gap-3">
        <label>
          Expected days
          <select
            className={inp}
            value={plan.mode}
            onChange={(e) => onChange({ ...plan, mode: e.target.value as Plan["mode"] })}
          >
            <option value="default">Use general settings</option>
            <option value="every">Every day</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekends">Weekends</option>
            <option value="off">Pause daily expectations</option>
          </select>
        </label>
        <label>
          Holiday or day off
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            className={inp}
            value={date}
            onChange={(e) => setDate(e.target.validity.valid ? e.target.value : "")}
          />
        </label>
        <button
          type="button"
          className="rounded border px-3 py-2 disabled:opacity-50"
          disabled={!date || plan.excluded.includes(date) || plan.excluded.length >= 366}
          onClick={() => {
            onChange({ ...plan, excluded: [...plan.excluded, date].sort() });
            setDate("");
          }}
        >
          Exclude date
        </button>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {plan.excluded.map((d) => (
          <button
            type="button"
            className="rounded bg-muted px-2 py-1"
            key={d}
            aria-label={"Restore " + d}
            onClick={() => onChange({ ...plan, excluded: plan.excluded.filter((x) => x !== d) })}
          >
            {d} ×
          </button>
        ))}
      </div>
    </details>
  );
}
