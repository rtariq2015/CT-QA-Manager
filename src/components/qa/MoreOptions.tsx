import type { ReactNode } from "react";

/** Keep secondary actions mounted so opening and closing the section preserves drafts. */
export function MoreOptions({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="qa-options my-3 min-w-0 rounded-xl border bg-card">
      <summary className="cursor-pointer rounded-xl px-4 py-3 font-semibold text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
        {title}
      </summary>
      <div className="min-w-0 border-t p-4">{children}</div>
    </details>
  );
}
