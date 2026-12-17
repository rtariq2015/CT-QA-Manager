type LovableErrorOptions = {
  mechanism?: "manual" | "onerror" | "unhandledrejection" | "react_error_boundary";
  handled?: boolean;
  severity?: "error" | "warning" | "info";
};

type LovableEvents = {
  track?: (event: string, properties?: Record<string, unknown>) => string | null;
  captureException?: (
    error: unknown,
    context?: Record<string, unknown>,
    options?: LovableErrorOptions,
  ) => void;
};

declare global {
  interface Window {
    __lovableEvents?: LovableEvents;
    __lovableReportRuntimeError?: (payload: {
      message: string;
      stack?: string;
      filename?: string;
    }) => void;
  }
}

export const PAGE_LOAD_FAILED = "CTQA_PAGE_LOAD_FAILED";
const MAX_ARGUMENT_BYTES = 512;

// Only fresh, finite literals from this module reach this check; never caller data.
function withinBudget(args: readonly unknown[]): boolean {
  return new TextEncoder().encode(JSON.stringify(args)).byteLength <= MAX_ARGUMENT_BYTES;
}

/** Optional host hooks receive only a support code, never the thrown value or context.
 * Hook presence is not a consent assertion. Explicit disabled policy performs no lookup/replay.
 */
export function reportLovableError(
  _error?: unknown,
  _context?: unknown,
  policy: "enabled" | "disabled" = "enabled",
  _eventCode?: unknown,
): void {
  if (policy !== "enabled" || typeof window === "undefined") return;
  // The event vocabulary currently has one member; unknown codes use that same fixed fallback.
  try {
    const args = [
      PAGE_LOAD_FAILED,
      {
        schemaVersion: 1,
        source: "react_error_boundary",
        boundary: "tanstack_root_error_component",
      },
      { mechanism: "react_error_boundary", handled: false, severity: "error" },
    ] as const;
    if (withinBudget(args)) window.__lovableEvents?.captureException?.(...args);
  } catch {
    // Reporting must not interrupt recovery or recursively report a hook failure.
  }
  try {
    const args = [{ message: PAGE_LOAD_FAILED }] as const;
    if (withinBudget(args)) window.__lovableReportRuntimeError?.(...args);
  } catch {
    // Independent hook: a failed lookup/invocation cannot block the other hook.
  }
}
