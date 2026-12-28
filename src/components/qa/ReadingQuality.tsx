import { useMemo } from "react";
import type { Report } from "@/lib/qa-data";
import { readingQuality } from "@/lib/qa-reading-quality";
import { Pill } from "./ui";

export function ReadingQuality({ report }: { report: Report }) {
  const check = useMemo(() => readingQuality(report), [report]);
  return (
    <details
      key={report.id}
      className="rounded-md border bg-card px-3 py-2 text-sm"
      open={check.adverse || check.conflict || check.state === "unreadable"}
    >
      <summary className="cursor-pointer">
        <span className="font-medium">Reading quality</span>{" "}
        <Pill tone={check.tone}>{check.label}</Pill>{" "}
        {check.total > 0 && (
          <span className="text-xs text-muted-foreground">
            {check.matched} of {check.total} printed rows matched to in-range readings
          </span>
        )}
      </summary>
      <p className="mt-2">{check.help}</p>
      {check.issues.length + check.matches.length > 0 && (
        <ul className="my-2 max-h-40 list-disc overflow-auto pl-5">
          {[...check.issues, ...check.matches].map((issue) => (
            <li className="break-words" key={issue}>
              {issue}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        This comparison covers extracted data in this PDF. Monthly coverage is tracked separately.
      </p>
    </details>
  );
}
