import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Report, ReportType } from "./qa-data";
import { desktop } from "./qa-desktop";
import { effectiveIdentity } from "./qa-identity";
import { getConnection, subscribe } from "./qa-logger";
import type { UnitConfig } from "./qa-settings";
import type { Filings } from "./qa-store-types";
import { triage } from "./qa-triage";

// Every existing report key is retained; its spelling is not evidence of synthetic data.
export function filedReport(report: Report, filings: Filings): Report {
  const type = Object.hasOwn(filings, report.id) ? filings[report.id] : undefined;
  return type ? { ...report, type, needsReview: false, autoFiled: false } : triage(report);
}

/** Every report read so far, and each one's filing and scanner as the pages show them. */
export function useReportLibrary(
  changed: () => void,
  configRef: RefObject<UnitConfig>,
  currentOverrides: RefObject<Filings>,
) {
  const [localReports, setReportState] = useState<Report[]>([]);
  const reportsRef = useRef<Report[]>([]);
  const publishTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const publishReports = useCallback(() => {
    clearTimeout(publishTimer.current);
    publishTimer.current = undefined;
    setReportState(reportsRef.current);
  }, []);
  const setLocalReports = useCallback(
    (next: Report[] | ((current: Report[]) => Report[])) => {
      changed();
      reportsRef.current = typeof next === "function" ? next(reportsRef.current) : next;
      // A desktop folder scan adds reports faster than the pages can usefully redraw. The
      // record above is always current; the pages catch up twice a second and when it ends.
      if (!desktop() || getConnection().state !== "reading") publishReports();
      else publishTimer.current ??= setTimeout(publishReports, 500);
    },
    [changed, publishReports],
  );
  useEffect(() => {
    const unsubscribe = subscribe(() => {
      if (publishTimer.current !== undefined && getConnection().state !== "reading")
        publishReports();
    });
    return () => {
      unsubscribe();
      clearTimeout(publishTimer.current);
      publishTimer.current = undefined;
    };
  }, [publishReports]);
  // A report's filing and scanner are worked out again only when the report, its filing
  // decision or the settings change, so adding one PDF does not redo the whole library.
  const projections = useRef<{
    config: UnitConfig;
    views: WeakMap<Report, { type: ReportType | undefined; view: Report }>;
  }>(undefined);
  const projectReports = useCallback(
    (reports: Report[], filings: Filings, config: UnitConfig): Report[] => {
      if (projections.current?.config !== config)
        projections.current = { config, views: new WeakMap() };
      const { views } = projections.current;
      return reports.map((report) => {
        const type = Object.hasOwn(filings, report.id) ? filings[report.id] : undefined;
        const known = views.get(report);
        if (known && known.type === type) return known.view;
        const filed = filedReport(report, filings);
        const view = { ...filed, identity: effectiveIdentity(filed, config) };
        views.set(report, { type, view });
        return view;
      });
    },
    [],
  );
  const currentReports = useCallback(
    () => projectReports(reportsRef.current, currentOverrides.current, configRef.current),
    [projectReports, configRef, currentOverrides],
  );
  return { localReports, reportsRef, setLocalReports, projectReports, currentReports };
}
