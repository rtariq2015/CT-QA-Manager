import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { QaProvider, useQa } from "@/lib/qa-store";
import { DEFAULT, normalizeConfig, SETTINGS_KEY, type ScannerUnit } from "@/lib/qa-settings";
import { newUnit } from "@/lib/qa-identity";
import { parseSiemensPages } from "@/lib/qa-parser";
import { trendCohorts, trendWarnings, type Report } from "@/lib/qa-data";
import { pauseImports } from "@/lib/qa-import-gate";
import { _reset } from "@/lib/qa-logger";
const scannerButtons = () => within(screen.getByRole("group", { name: "Scanner" }));
const chooseScanner = (id: string) =>
  fireEvent.click(
    scannerButtons()
      .getAllByRole<HTMLButtonElement>("button")
      .find((b) => b.value === id)!,
  );
const router = vi.hoisted(() => ({
  search: {} as { unit?: string; scanner?: string; metric?: string },
  state: {} as { qaTrendCohort?: string; qaTrendEpisode?: string; qaTrendContext?: string },
  listeners: new Set<() => void>(),
  links: [] as { search: unknown; state: unknown }[],
}));
vi.mock("@tanstack/react-router", async () => {
  const React = await import("react");
  const useRouterSearch = () =>
    React.useSyncExternalStore(
      (notify) => {
        router.listeners.add(notify);
        return () => router.listeners.delete(notify);
      },
      () => router.search,
    );
  return {
    createFileRoute: () => (options: { component: ComponentType }) => ({
      ...options,
      useSearch: useRouterSearch,
      useNavigate:
        () =>
        async (options: {
          search: typeof router.search | ((prior: typeof router.search) => typeof router.search);
          state?: typeof router.state;
        }) => {
          router.search =
            typeof options.search === "function" ? options.search(router.search) : options.search;
          router.state = options.state ?? {};
          for (const notify of router.listeners) notify();
        },
    }),
    useLocation: ({
      select,
    }: {
      select: (location: { state: typeof router.state }) => unknown;
    }) => {
      useRouterSearch();
      return select({ state: router.state });
    },
    Link: ({
      children,
      to,
      search,
      state,
    }: {
      children: ReactNode;
      to: string;
      search?: typeof router.search;
      state?: typeof router.state;
    }) => (
      <a
        href={to}
        onClick={(e) => {
          e.preventDefault();
          if (to === "/trends") {
            router.links.push({ search, state });
            router.search = search ?? {};
            router.state = state ?? {};
            for (const notify of router.listeners) notify();
          }
        }}
      >
        {children}
      </a>
    ),
  };
});
// Fixed chart dimensions replace only ResponsiveContainer layout, not chart/selection logic.
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts"),
    React = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement }) => (
      <div>
        {React.cloneElement(children as ReactElement<{ width: number; height: number }>, {
          width: 700,
          height: 320,
        })}
      </div>
    ),
  };
});
import { Route as TrendsRoute } from "@/routes/trends";
import { Route as TodayRoute } from "@/routes/index";
const Trends = (TrendsRoute as unknown as { component: ComponentType }).component;
const Today = (TodayRoute as unknown as { component: ComponentType }).component;
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  _reset();
  router.listeners.clear();
  router.search = {};
  router.state = {};
  router.links = [];
  vi.restoreAllMocks();
});
function parsed(unit: ScannerUnit, n: number, value: number): Report {
  const report = parseSiemensPages(
    [
      {
        page: 1,
        lines: [
          "Product Name SOMATOM Drive",
          "Software Version syngo CT VB30A",
          `2026-11-0${n} 07:00:00`,
        ],
      },
      { page: 2, lines: ["1. Quality Daily Noise NOT OK....3"] },
      {
        page: 3,
        lines: [
          "1. Quality Daily Noise",
          "Test: Body mode",
          "Voltage 120 kV",
          "Kernel Br40",
          "Last IEC Constancy Reference measurement: 2026-01-01",
          "Results for System A",
          `Slice 1 ${value} HU (5)`,
          `Tolerance 0 ... 10 HU`,
        ],
      },
    ],
    "same-name.pdf",
    1,
  );
  return {
    ...report,
    id: `raw-${unit.id}-${n}`,
    originalUrl: "about:blank",
    identity: { state: "assigned", unitId: unit.id, archiveRoot: unit.archiveRoot, printed: [] },
  };
}
async function mount(
  options: {
    today?: boolean;
    change?: (reports: Report[]) => Report[];
    state?: typeof router.state;
    unit?: string;
    filing?: (report: Report) => Report["type"];
  } = {},
) {
  const a = newUnit("Same", "drive", "", { location: "Bay" }),
    b = newUnit("Same", "drive", "", { location: "Bay" });
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [a, b],
    sources: [],
    identifierMappings: [],
    assignments: {},
  });
  const original = [5, 6, 7, 8].map((v, i) => parsed(a, i + 1, v));
  const raw = options.change ? options.change(original) : original;
  const other = [5, 6, 7, 8].map((v, i) => parsed(b, i + 1, v));
  router.search = { unit: options.unit ?? a.id, metric: "noise" };
  router.state = options.state ?? {};
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  const filings = {
    r42: "Monthly",
    __proto__: null,
    ...Object.fromEntries([...raw, ...other].map((r) => [r.id, options.filing?.(r) ?? "Daily"])),
  };
  const stored = JSON.stringify(filings);
  localStorage.setItem("qa-filings", stored);
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  const rendered = render(
    <QaProvider>
      {options.today ? <Today /> : <Trends />}
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.catalogReadyForScan).toBe(true));
  act(() => {
    for (const r of [...raw, ...other]) qa.addReport(r);
  });
  return {
    a,
    b,
    raw,
    other,
    stored,
    rendered,
    get qa() {
      return qa;
    },
  };
}
const pick = () =>
  screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Comparable readings",
  });
it("charts four real parsed report acquisitions, exposes raw exceptions and preserves filings/roots/identity", async () => {
  const f = await mount();
  expect(screen.getByText("4 readings from 4 reports")).toBeInTheDocument();
  expect(screen.getByText(/^Enough comparable reports/)).toBeInTheDocument();
  expect(screen.getByText("30% of half the limit range · 4 reports")).toBeInTheDocument();
  const table = screen.getByRole("table", { name: "Original trend readings" });
  expect(within(table).getAllByRole("row")).toHaveLength(5);
  expect(within(table).getAllByText("NOT OK")).toHaveLength(4);
  expect(f.raw[0]?.measurements[0]).toMatchObject({
    value: 5,
    baseline: 5,
    referenceDate: "2026-01-01",
    referenceTest: false,
    lower: 0,
    upper: 10,
  });
  expect(scannerButtons().getByRole("button", { pressed: true })).toHaveValue(f.a.id);
  fireEvent.click(within(table).getByRole("button", { name: `Open ${f.raw[0]!.id} reading 1` }));
  fireEvent.click(screen.getByRole("button", { name: "View PDF" }));
  expect(document.querySelector("iframe")).toBeInTheDocument();
  for (const r of f.raw) {
    const current = f.qa.reports.find((x) => x.id === r.id)!;
    expect(current.measurements).toEqual(r.measurements);
    expect(current.identity).toMatchObject(r.identity!);
    expect(current.printedStatus).toBe("NOT OK");
    expect(current.originalUrl).toBe(r.originalUrl);
  }
  expect(localStorage.getItem("qa-filings")).toBe(f.stored);
});
it("requires exact cohort selection for ambiguous old context links and never mixes a reference band", async () => {
  const f = await mount({
    state: { qaTrendContext: "120 kV · Body mode · Tube A · Slice 1 · Br40" },
    change: (reports) =>
      reports.map((r) => ({
        ...r,
        measurements: [
          ...r.measurements,
          { ...r.measurements[0]!, referenceTest: true, baseline: 4, upper: 12 },
        ],
      })),
  });
  expect(pick().value).toBe("");
  expect(screen.getByText(/kept apart/)).toBeInTheDocument();
  const reference = Array.from(pick().options).find((o) => o.text.includes(" · Reference ·"))!;
  fireEvent.change(pick(), { target: { value: reference.value } });
  expect(screen.getByText("4 readings from 4 reports")).toBeInTheDocument();
  expect(screen.getByText("0 … 12")).toBeInTheDocument();
  expect(screen.getByRole("table")).not.toHaveTextContent("Out of limit");
  const routine = Array.from(pick().options).find((o) => o.text.includes(" · Routine ·"))!;
  fireEvent.change(pick(), { target: { value: routine.value } });
  expect(screen.getByText("0 … 10")).toBeInTheDocument();
  expect(localStorage.getItem("qa-filings")).toBe(f.stored);
});
it("Today excludes future reports from its warnings while keeping them in the library", async () => {
  const f = await mount({
    today: true,
    change: (reports) => reports.map((r, i) => i === 3 ? { ...r, date: "2099-07-04" } : r),
  });
  expect(f.qa.reports.some((r) => r.date === "2099-07-04")).toBe(true);
  const links = screen
    .getAllByRole("link")
    .filter((a) => a.textContent?.includes("across 4 distinct comparable reports"));
  expect(links).toHaveLength(1);
  fireEvent.click(links[0]!);
  expect(router.links[0]?.search).toMatchObject({ unit: f.b.id });
});

it("Today warning navigates to the exact derived episode and physical scanner", async () => {
  const f = await mount({ today: true });
  expect(screen.getByRole("progressbar", { name: "Recorded monthly tests" })).toHaveAttribute(
    "max",
    "16",
  );
  const links = screen
    .getAllByRole("link")
    .filter((a) => a.textContent?.includes("across 4 distinct comparable reports"));
  expect(links).toHaveLength(2);
  fireEvent.click(links[0]!);
  const target = router.links[0]!;
  expect(target.search).toMatchObject({ unit: f.a.id, metric: "noise" });
  const warning = trendWarnings(
    f.qa.reports.filter((r) => r.identity?.unitId === f.a.id),
    "drive",
  )[0]!;
  expect(target.state).toEqual({ qaTrendCohort: warning.cohort, qaTrendEpisode: warning.episode });
  f.rendered.rerender(
    <QaProvider>
      <Trends />
    </QaProvider>,
  );
  await screen.findByText("4 readings from 4 reports");
  expect(pick().value).toBe(JSON.stringify([warning.cohort, warning.episode]));
  expect(scannerButtons().getByRole("button", { pressed: true })).toHaveValue(f.a.id);
  expect(screen.getByRole("table")).not.toHaveTextContent(f.other[0]!.id);
});
it.each(["Other", "Monthly"] as const)(
  "Today retains a valid four-Daily warning after an earlier parsed %s report",
  async (type) => {
    const f = await mount({
      today: true,
      change: (reports) => [
        {
          ...reports[0]!,
          id: "earlier-nonDaily",
          date: "2026-10-31",
          measurements: [{ ...reports[0]!.measurements[0]!, value: 4 }],
        },
        ...reports,
      ],
      filing: (r) => (r.id === "earlier-nonDaily" ? type : "Daily"),
    });
    const before = JSON.stringify(f.qa.reports),
      cohort = trendCohorts(f.qa.reports, f.a.id, "drive");
    expect(cohort).toHaveLength(1);
    expect(cohort[0]?.points).toHaveLength(5);
    const links = screen
      .getAllByRole("link")
      .filter((a) => a.textContent?.includes("across 4 distinct comparable reports"));
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]!);
    expect(router.links[0]?.search).toMatchObject({ unit: f.a.id });
    expect(router.links[0]?.state).toEqual({
      qaTrendCohort: cohort[0]?.id,
      qaTrendEpisode: cohort[0]?.episode,
    });
    expect(f.qa.reports.find((r) => r.id === "earlier-nonDaily")?.type).toBe(type);
    expect(JSON.stringify(f.qa.reports)).toBe(before);
    expect(localStorage.getItem("qa-filings")).toBe(f.stored);
  },
);
it("removes a displayed source when the existing assignment UI moves the report to another physical scanner", async () => {
  const f = await mount(),
    original = f.raw[0]!,
    rawBefore = JSON.stringify(f.raw);
  fireEvent.click(screen.getByRole("button", { name: `Open ${original.id} reading 1` }));
  fireEvent.click(screen.getByRole("button", { name: "View PDF" }));
  expect(document.querySelector("iframe")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Scanner for this report" }), {
    target: { value: f.b.id },
  });
  fireEvent.click(screen.getByRole("button", { name: "Move to this scanner" }));
  await waitFor(() => expect(f.qa.config.assignments[original.id]?.unitId).toBe(f.b.id));
  expect(router.search.unit).toBe(f.a.id);
  expect(document.querySelector("iframe")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "View PDF" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Scanner for this report" })).toBeNull();
  expect(screen.getByRole("table", { name: "Original trend readings" })).not.toHaveTextContent(
    original.id,
  );
  expect(f.qa.reports.filter((r) => r.id === original.id)).toHaveLength(1);
  const moved = f.qa.reports.find((r) => r.id === original.id)!;
  expect(moved.identity?.unitId).toBe(f.b.id);
  expect(moved).toMatchObject({
    id: original.id,
    date: original.date,
    time: original.time,
    fileName: original.fileName,
    originalUrl: original.originalUrl,
    printedStatus: "NOT OK",
    measurements: original.measurements,
  });
  expect(JSON.stringify(f.raw)).toBe(rawBefore);
  expect(f.qa.config.units.find((u) => u.id === f.a.id)?.archiveRoot).toBe(f.a.archiveRoot);
  expect(f.qa.config.units.find((u) => u.id === f.b.id)?.archiveRoot).toBe(f.b.archiveRoot);
  expect(localStorage.getItem("qa-filings")).toBe(f.stored);
  chooseScanner(f.b.id);
  expect(screen.getByRole("table", { name: "Original trend readings" })).toHaveTextContent(
    original.id,
  );
  fireEvent.click(screen.getByRole("button", { name: `Open ${original.id} reading 1` }));
  expect(screen.getByText("Printed NOT OK")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "View PDF" }));
  expect(document.querySelector("iframe")?.getAttribute("src")).toBe(
    `${original.originalUrl}#page=3`,
  );
  expect(f.qa.reports.filter((r) => r.id === original.id)).toHaveLength(1);
  expect(localStorage.getItem("qa-filings")).toBe(f.stored);
});
it("resolves same-ID source metadata refresh from current selected points instead of the opening snapshot", async () => {
  const f = await mount(),
    original = f.raw[0]!;
  fireEvent.click(screen.getByRole("button", { name: `Open ${original.id} reading 1` }));
  fireEvent.click(screen.getByRole("button", { name: "View PDF" }));
  const refreshed = {
    ...original,
    fileName: "refreshed-synthetic.pdf",
    originalUrl: "about:blank?refreshed",
  };
  act(() => {
    f.qa.addReport(refreshed);
  });
  expect(document.querySelector("iframe")?.getAttribute("src")).toBe(
    "about:blank?refreshed#page=3",
  );
  expect(screen.getByTitle("PDF refreshed-synthetic.pdf")).toBeInTheDocument();
  expect(screen.queryByTitle(`PDF ${original.fileName}`)).toBeNull();
  expect(f.qa.reports.filter((r) => r.id === original.id)).toHaveLength(1);
  expect(f.qa.reports.find((r) => r.id === original.id)?.measurements).toEqual(
    original.measurements,
  );
  expect(localStorage.getItem("qa-filings")).toBe(f.stored);
});
it("honors a new exact history link after a manual selection and hides stale source previews", async () => {
  const f = await mount({
    change: (reports) =>
      reports.map((r) => ({
        ...r,
        measurements: [
          ...r.measurements,
          { ...r.measurements[0]!, referenceTest: true, baseline: 4 },
        ],
      })),
  });
  const reference = Array.from(pick().options).find((o) => o.text.includes(" · Reference ·"))!;
  fireEvent.change(pick(), { target: { value: reference.value } });
  fireEvent.click(screen.getByRole("button", { name: `Open ${f.raw[0]!.id} reading 2` }));
  fireEvent.click(screen.getByRole("button", { name: "View PDF" }));
  expect(document.querySelector("iframe")).toBeInTheDocument();
  const routine = trendCohorts(f.raw, f.a.id, "drive").find(
    (c) => c.points[0]?.m.referenceTest === false,
  )!;
  act(() => {
    router.state = { qaTrendCohort: routine.id, qaTrendEpisode: routine.episode };
    router.search = { ...router.search };
    for (const notify of router.listeners) notify();
  });
  expect(pick().value).toBe(JSON.stringify([routine.id, routine.episode]));
  expect(document.querySelector("iframe")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: `Open ${f.raw[0]!.id} reading 1` }));
  // The same report preview component may retain its explicit PDF view, but it must never cross scopes.
  chooseScanner(f.b.id);
  expect(document.querySelector("iframe")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: `Open ${f.raw[0]!.id} reading 1` })).toBeNull();
  expect(localStorage.getItem("qa-filings")).toBe(f.stored);
});
it("keeps missing/ambiguous evidence visible but unconnected without a reference average or false stability", async () => {
  await mount({
    change: (reports) =>
      reports.slice(0, 1).map((r) => ({
        ...r,
        extractionIncomplete: true,
        measurements: [
          { ...r.measurements[0]!, context: "Voltage unknown" },
          { ...r.measurements[0]!, context: "Voltage unknown", value: 11 },
        ],
      })),
  });
  expect(screen.getByText("2 readings from 1 report")).toBeInTheDocument();
  expect(screen.getByText(/^Not enough comparable reports/)).toBeInTheDocument();
  expect(screen.getByText("Not shown: baseline unclear")).toBeInTheDocument();
  expect(screen.getByRole("table")).toHaveTextContent("Out of limit");
  expect(screen.getByRole("table")).toHaveTextContent("Incomplete extraction");
  expect(pick().selectedOptions[0]?.text).toContain("Cannot be compared");
  fireEvent.click(screen.getByRole("button", { name: "Outside limits only (1)" }));
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(2);
  expect(screen.getByText("2 readings from 1 report")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show all readings" }));
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3);
});
it("limits ranges using the selected cohort dates and keeps a scanner chosen", async () => {
  const f = await mount({
    change: (reports) => [
      ...reports,
      {
        ...reports[0]!,
        id: "unrelated-later",
        date: "2028-01-01",
        measurements: [{ ...reports[0]!.measurements[0]!, metric: "water" }],
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "90 days" }));
  expect(screen.getByText("4 readings from 4 reports")).toBeInTheDocument();
  chooseScanner(f.b.id);
  expect(screen.getByRole("table")).toHaveTextContent(f.other[0]!.id);
  expect(screen.getByRole("table")).not.toHaveTextContent(f.raw[0]!.id);
  // A chosen scanner cannot be cleared back to "no scanner".
  expect(scannerButtons().queryByRole("button", { name: "All scanners" })).toBeNull();
});
it("does not show a Today four-report warning for only two reports with routine/reference pairs", async () => {
  const f = await mount({
    today: true,
    change: (reports) =>
      reports.slice(0, 2).map((r) => ({
        ...r,
        measurements: [
          ...r.measurements,
          { ...r.measurements[0]!, referenceTest: true, value: r.measurements[0]!.value + 0.5 },
        ],
      })),
  });
  // The other physical scanner still legitimately has four reports.
  const links = screen
    .getAllByRole("link")
    .filter((a) => a.textContent?.includes("across 4 distinct comparable reports"));
  expect(links).toHaveLength(1);
  fireEvent.click(links[0]!);
  expect(router.links[0]?.search).toMatchObject({ unit: f.b.id });
  expect(trendCohorts(f.raw, f.a.id, "drive").flatMap((c) => c.points)).toHaveLength(4);
});
it("compares separate scanners on shared scales without pooling readings", async () => {
  const f = await mount();
  fireEvent.click(screen.getByText("Compare scanners"));
  fireEvent.change(screen.getByLabelText("Second scanner"), { target: { value: f.b.id } });
  expect(screen.getAllByRole("figure")).toHaveLength(2);
  expect(screen.getByText(/Comparison window/)).toBeVisible();
  expect(screen.getByText("4 readings from 4 reports")).toBeVisible();
});
it("does not compare scanners with different printed limits", async () => {
  const f = await mount({
    change: (rows) =>
      rows.map((r) => ({ ...r, measurements: r.measurements.map((m) => ({ ...m, upper: 12 })) })),
  });
  fireEvent.click(screen.getByText("Compare scanners"));
  fireEvent.change(screen.getByLabelText("Second scanner"), { target: { value: f.b.id } });
  expect(screen.getByText(/No matching series/)).toBeVisible();
  expect(screen.queryByRole("figure")).toBeNull();
});
it("restricts readings to custom dates and clears a reversed range", async () => {
  await mount();
  fireEvent.click(screen.getByRole("button", { name: "Custom" }));
  fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-02" } });
  fireEvent.change(screen.getByLabelText("Through"), { target: { value: "2026-11-03" } });
  expect(screen.getByText("2 readings from 2 reports")).toBeVisible();
  fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-04" } });
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText(/Choose both dates/)).toBeVisible();
});

it("shows both tubes at once, counts each report once and opens exact details", async () => {
  await mount({
    change: (rs) =>
      rs.map((r) => ({
        ...r,
        measurements: [...r.measurements, { ...r.measurements[0]!, tube: "B" as const }],
      })),
  });
  fireEvent.click(screen.getByRole("button", { name: "Overview" }));
  expect(screen.getByText("4 reports in range · 8 readings · 2 groups")).toBeVisible();
  expect(screen.getByText("4 NOT OK")).toBeVisible();
  expect(document.querySelectorAll("article polyline")).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: /Details ·/ })[1]!);
  expect(screen.getByText("4 readings from 4 reports")).toBeVisible();
});
it("leaves all dots visible when duplicate timestamps prevent a line", async () => {
  await mount({
    change: (rs) =>
      Array.from({ length: 121 }, (_, i) => ({
        ...rs[0]!,
        id: "synth" + i,
        date: new Date(Date.UTC(2026, 0, 1 + Math.max(0, i - 1))).toISOString().slice(0, 10),
      })),
  });
  expect(screen.getByRole("table").querySelectorAll("tbody tr")).toHaveLength(121);
  expect(document.querySelectorAll('circle[r="2"]')).toHaveLength(121);
});
it("exports every group even before showing more charts", async () => {
  const lib = await import("@/lib/qa-library");
  const save = vi.spyOn(lib, "download").mockImplementation(() => {});
  await mount({
    change: (rs) =>
      Array.from({ length: 8 }, (_, i) => ({
        ...rs[0]!,
        id: "example" + i,
        extractionIncomplete: true,
        fileName: "=test.pdf",
      })),
  });
  fireEvent.click(screen.getByRole("button", { name: "Overview" }));
  fireEvent.click(screen.getByText("All history"));
  expect(document.querySelectorAll("article")).toHaveLength(6);
  fireEvent.click(screen.getByText("Export readings CSV"));
  const csv = String(save.mock.calls[0]![1]);
  expect(csv.split("\r\n")).toHaveLength(9);
  expect(csv).toContain("'=test.pdf");
  fireEvent.click(screen.getByText("Save charts"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(String(save.mock.calls[1]![1]).match(/<article/g)).toHaveLength(8);
});
