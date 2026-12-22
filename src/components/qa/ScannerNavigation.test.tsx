import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { newUnit } from "@/lib/qa-identity";
import { DEFAULT, normalizeConfig } from "@/lib/qa-settings";
import { scanColor, swatches } from "@/lib/qa-scanner-colors";
import { UnitFilter } from "./UnitFilter";
import { Route as Folders } from "@/routes/folders";
import { Route as Reports } from "@/routes/reports";

type Search = { unit?: string; view?: string };
const state = vi.hoisted(() => ({ search: {} as Search }));
const units = [newUnit("Room A", "flash"), newUnit("Room B", "flash")];
const config = normalizeConfig({
  ...DEFAULT,
  schemaVersion: 2,
  units,
  assignments: {},
  sources: [],
});
const reports = units.map((unit, i) => ({
  id: "test-" + i,
  scanner: "flash",
  date: i ? "2026-12-08" : "2025-12-07",
  type: "Monthly",
  printedStatus: "OK",
  fileName: "synthetic.pdf",
  measurements: [],
  printedSections: [],
  identity: { state: "assigned", unitId: unit.id, archiveRoot: unit.archiveRoot, printed: [] },
}));
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({ config, reports, today: "2026-12-12", schedule: { days: "every" } }),
}));
vi.mock("./useFolderReader", () => ({ picker: () => undefined, useFolderReader: () => ({}) }));
vi.mock("./usePdfIdentification", () => ({ usePdfIdentification: () => ({}) }));
vi.mock("./LiveLog", () => ({ useConnection: () => ({}) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: object) => ({
    ...options,
    useSearch: () => state.search,
    useNavigate:
      () =>
      ({ search }: { search: (s: Search) => Search }) => {
        state.search = search(state.search);
      },
  }),
  useLocation: () => undefined,
}));
afterEach(() => {
  cleanup();
  state.search = {};
});
function mount(route: unknown) {
  const Page = (route as { component: ComponentType }).component;
  const view = render(<Page />);
  return (name: string) => {
    fireEvent.click(
      within(screen.getByRole("group", { name: "Scanner" })).getByRole("button", { name }),
    );
    view.rerender(<Page />);
  };
}
it("opens the new scanner's years from inside another scanner's month", () => {
  state.search = { unit: units[0]!.id };
  const choose = mount(Folders);
  fireEvent.click(screen.getByText("2025"));
  fireEvent.click(screen.getByText(/December/));
  choose("Room B");
  expect(screen.getByText("2026")).toBeVisible();
  expect(screen.queryByText("2025")).toBeNull();
  expect(screen.getByRole("navigation", { name: "Folder path" })).toHaveTextContent("Room B");
  choose("All scanners");
  expect(screen.getByRole("navigation", { name: "Folder path" })).not.toHaveTextContent("Room B");
});
it("defaults to a single scanner calendar and keeps same-model scanners separate", () => {
  const choose = mount(Reports);
  expect(screen.getByRole("button", { name: "Calendar", pressed: true })).toBeVisible();
  const legend = screen.getByRole("list", { name: "Calendar legend" });
  for (const label of ["Daily OK", "Daily flagged", "Daily needs review", "Daily missing"])
    expect(legend).toHaveTextContent(label);
  const day = () => document.querySelector('[data-day-cell][aria-label^="2026-12-08"]');
  expect(screen.getByText("Monthly reports · 0")).toBeVisible();
  expect(day()).not.toHaveAttribute("aria-label", expect.stringContaining("Monthly report"));
  choose("Room B");
  expect(screen.getByText("Monthly reports · 1")).toBeVisible();
  expect(day()).toHaveAttribute("aria-label", expect.stringContaining("Monthly report"));
  choose("All scanners");
  expect(screen.getByRole("button", { name: "List", pressed: true })).toBeVisible();
});

it("updates review counts and scanner choices as Settings changes", () => {
  const next = newUnit("Room C", "drive");
  const props = {
    value: units[0]!.id,
    onChange: vi.fn(),
    counts: { [units[0]!.id]: 2, legacy: 1 },
  };
  const view = render(<UnitFilter {...props} />);
  expect(screen.getByRole("button", { name: "All scanners 3" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Room A 2", pressed: true })).toBeVisible();
  const dot = (name: string) =>
    screen.getByRole("button", { name }).querySelector<HTMLElement>('[aria-hidden="true"]');
  expect(dot("Room A 2")).toBeVisible();
  expect(dot("Room B 0")).toBeVisible();
  expect(dot("All scanners 3")).toBeNull();
  expect(dot("Unmatched 1")).toBeNull();
  const before = config.units;
  try {
    config.units = [...before, next];
    view.rerender(<UnitFilter {...props} counts={{ [next.id]: 4 }} />);
    expect(dot("Room C 4")).toBeVisible();
    const markup = renderToStaticMarkup(<UnitFilter {...props} />);
    expect(markup).toContain(scanColor.flash);
    expect(markup).toContain(swatches.Orange);
    expect(markup).toContain(scanColor.drive);
    fireEvent.click(screen.getByRole("button", { name: "Room C 4" }));
    expect(props.onChange).toHaveBeenCalledWith(next.id);
  } finally {
    config.units = before;
  }
});
