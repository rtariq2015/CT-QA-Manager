import type { ComponentType, ReactNode } from "react";
import type { UnitConfig } from "@/lib/qa-settings";
import type { Report } from "@/lib/qa-data";
type MockRoute = { component: ComponentType };
import { render, cleanup, screen, fireEvent } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { newUnit } from "@/lib/qa-identity";
import { DEFAULT, normalizeConfig } from "@/lib/qa-settings";
const state = vi.hoisted(() => ({
  search: {} as { unit?: string | undefined },
  config: null as UnitConfig | null,
  reports: [] as Report[],
}));
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({
    reports: state.reports,
    today: "2026-12-15",
    schedule: { days: "every", dueDay: 10 },
    config: state.config,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: MockRoute) => ({
    ...options,
    useSearch: () => state.search,
    useNavigate: () => vi.fn(),
  }),
  Link: ({ children, to, search }: { children: ReactNode; to: string; search?: object }) => (
    <a href={`${to}?${JSON.stringify(search)}`}>{children}</a>
  ),
}));
import { Route } from "./monthly";
afterEach(() => {
  cleanup();
  state.reports = [];
});
it.each(["first", "second", undefined, "legacy", "unit-invalid"])(
  "prints only the selected or first scanner and rejects an invalid selection %s",
  (pick) => {
    const a = newUnit("Renamed X.cite", "xcite"),
      b = newUnit("Renamed X.cite", "xcite");
    a.serial = "000-A";
    b.serial = "000-B";
    state.config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [a, b],
      sources: [],
      assignments: {},
    });
    state.search = {
      unit: pick === "first" ? a.id : pick === "second" ? b.id : pick,
    };
    const Component = (Route as unknown as MockRoute).component;
    const { container, getByRole } = render(<Component />);
    const print = container.querySelector("section")!;
    // With no scanner chosen, the page opens on the first scanner in Settings.
    if (pick === "first" || pick === "second" || pick === undefined) {
      const first = state.config.units[0]!,
        chosen = pick === "second" ? b : pick === "first" ? a : first,
        other = chosen.id === a.id ? b : a;
      expect(print.textContent).toContain(chosen.id);
      expect(print.textContent).toContain(chosen.serial);
      expect(print.textContent).not.toContain(other.id);
      expect(print.textContent).not.toContain("Flash");
      expect(print.querySelectorAll("h2")).toHaveLength(1);
    } else {
      expect(print.textContent).not.toContain("Daily reports received");
      fireEvent.click(screen.getByText("Print or save a monthly summary"));
      expect(getByRole("button", { name: "Print monthly summary" })).toBeDisabled();
    }
  },
);

it("shows a checklist for the chosen or first scanner, and its links keep that scanner", () => {
  const a = newUnit("Same", "flash"),
    b = newUnit("Same", "flash");
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [a, b],
    sources: [],
    assignments: {},
  });
  state.reports = [a, b].map((unit, i) => ({
    id: `report-${i}`,
    fileName: "synthetic.pdf",
    date: "2026-12-10",
    time: "07:00:00",
    scanner: "flash",
    pages: 1,
    type: "Monthly",
    suggested: "Monthly",
    confidence: "likely",
    needsReview: true,
    printedStatus: "NOT OK",
    printedSections: [{ label: "MTF", status: "NOT OK", page: 1 }],
    measurements: [],
    identity: { state: "assigned", unitId: unit.id, archiveRoot: unit.archiveRoot, printed: [] },
  })) as unknown as Report[];
  const Component = (Route as unknown as MockRoute).component;
  state.search = { unit: "unit-invalid" };
  render(<Component />);
  expect(screen.getByRole("status")).toHaveTextContent("Choose a scanner");
  expect(screen.queryByRole("list", { name: "Latest Monthly results" })).toBeNull();
  expect(screen.queryByText(/no result found/)).toBeNull();
  cleanup();
  state.search = {};
  render(<Component />);
  const first = state.config.units[0]!.id;
  expect(
    screen.getByRole("group", { name: "Scanner" }).querySelector("[aria-pressed=true]"),
  ).toHaveValue(first);
  for (const href of screen.getAllByRole("link").map((link) => link.getAttribute("href")!))
    expect(href).toContain(`"unit":"${first}"`);
  cleanup();
  state.search = { unit: b.id };
  state.reports.push({
    ...state.reports[1]!,
    id: "future-result",
    date: "2026-12-16",
    printedStatus: "OK",
    printedSections: [{ label: "Table Positioning", status: "OK", page: 1 }],
  });
  render(<Component />);
  expect(screen.getByText("1 of 8 tests recorded")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Latest Monthly results" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Flash" })).toBeNull();
  const links = screen.getAllByRole("link").map((link) => link.getAttribute("href")!);
  expect(links.some((href) => href.startsWith("/review?"))).toBe(true);
  expect(links.some((href) => href.startsWith("/reports?"))).toBe(true);
  for (const href of links) {
    expect(href).toContain(`"unit":"${b.id}"`);
    expect(href).not.toContain('"scanner"');
  }
});

it("prints active scanners with separate schedules and restores the selected summary", () => {
  const a = newUnit("Alpha", "xcite"),
    b = newUnit("Beta", "xcite");
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 3,
    units: [
      a,
      { ...b, dailyPlan: { mode: "off", excluded: [] } },
      { ...newUnit("Past", "flash"), retired: true },
    ],
    sources: [],
    assignments: {},
    identifierMappings: [],
  });
  state.search = { unit: a.id };
  state.reports = [];
  const Component = (Route as unknown as MockRoute).component;
  const { container } = render(<Component />);
  const print = container.querySelector("section")!;
  const spy = vi.spyOn(window, "print").mockImplementation(() => {
    expect(print.querySelectorAll("h2")).toHaveLength(2);
    expect(print.textContent).toContain("0 of 0 scheduled days");
    expect(print.textContent).toContain("0 of 15 scheduled days");
    expect(print.textContent).not.toContain("Past");
  });
  try {
    fireEvent.click(screen.getByText("Print or save a monthly summary"));
    fireEvent.click(screen.getByText("Print department summary"));
    expect(spy).toHaveBeenCalledOnce();
    expect(print.querySelectorAll("h2")).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});
