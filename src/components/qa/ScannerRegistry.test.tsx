import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { QaProvider, useQa } from "@/lib/qa-store";
import { SETTINGS_KEY, normalizeConfig, configuredScanners } from "@/lib/qa-settings";
import { newSource, newUnit } from "@/lib/qa-identity";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { _reset, recordFolderCheck } from "@/lib/qa-logger";
import { pauseImports } from "@/lib/qa-import-gate";
import { ScannerLights } from "./FolderStatus";
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType }) => options,
  Link: ({ children, search }: { children: ReactNode; search?: { unit?: string } }) => (
    <a data-unit={search?.unit}>{children}</a>
  ),
}));
import { Route } from "@/routes/index";
const Today = (Route as unknown as { component: ComponentType }).component;
beforeEach(() => {
  localStorage.clear();
  _reset();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  _reset();
});
it("shows same-name/location physical units before reports, keeps no-folder neutral and ignores stale revision checks", async () => {
  const a = newUnit("Xcite", "xcite", "", { location: "Bay Ridge" }),
    b = newUnit("Xcite", "xcite", "", { location: "Bay Ridge" }),
    source = newSource(a, "/synthetic/old");
  const initial = normalizeConfig({
    schemaVersion: 3,
    units: [a, b],
    sources: [source],
    identifierMappings: [],
    assignments: {},
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(initial));
  recordFolderCheck(source, true);
  let current!: ReturnType<typeof useQa>;
  function Probe() {
    current = useQa();
    return null;
  }
  render(
    <QaProvider>
      <ScannerLights />
      <Today />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(current.catalogReadyForScan).toBe(true));
  const lights = screen.getByRole("list", { name: "Scanner folder connections" });
  for (const unit of [a, b])
    expect(within(lights).getByText(unitDisplayName(unit, [a, b]))).toBeInTheDocument();
  expect(within(lights).getAllByRole("listitem")).toHaveLength(2);
  expect(within(lights).getByRole("img", { name: "No intake folder selected" })).not.toHaveClass(
    "bg-ok",
  );
  expect(
    within(lights).getByRole("img", { name: "All folder checks succeeded" }),
  ).toBeInTheDocument();
  expect(screen.getAllByText("Daily missing")).toHaveLength(2);
  expect(screen.queryByText("Printed OK")).toBeNull();
  expect(document.querySelectorAll(`a[data-unit="${a.id}"]`).length).toBeGreaterThan(0);
  expect(document.querySelectorAll(`a[data-unit="${b.id}"]`).length).toBeGreaterThan(0);
  const root = a.archiveRoot;
  await act(async () => {
    await current.saveConfig({
      ...current.config,
      units: current.config.units.map((unit) =>
        unit.id === a.id ? { ...unit, name: "Renamed", location: "Other site" } : unit,
      ),
      sources: [{ ...source, path: "/synthetic/new" }],
    });
  });
  expect(current.config.units.find((unit) => unit.id === a.id)?.archiveRoot).toBe(root);
  expect(current.config.sources[0]?.bindingRevision).toBe(2);
  expect(within(lights).getByText("Renamed · Other site")).toBeInTheDocument();
  expect(within(lights).queryByRole("img", { name: "All folder checks succeeded" })).toBeNull();
  expect(within(lights).getByRole("img", { name: "Folder checks pending" })).toBeInTheDocument();
});
it("uses location then exact unique key disambiguation and keeps provisional/retired states honest", async () => {
  const first = {
      ...newUnit("Duplicate", "xcite", "", { location: "Bay" }),
      id: "unit-00000000-0000-4000-8000-000011112222",
      archiveRoot: "Unit-00000000-0000-4000-8000-000011112222",
    },
    second = {
      ...newUnit("Duplicate", "xcite", "", { location: "Bay" }),
      id: "unit-10000000-0000-4000-8000-000011112222",
      archiveRoot: "Unit-10000000-0000-4000-8000-000011112222",
    };
  // Legacy root fixtures intentionally have no naming snapshot.
  delete first.archiveNaming;
  delete second.archiveNaming;
  expect(unitDisplayName(first, [first, second])).not.toBe(
    unitDisplayName(second, [first, second]),
  );
  const provisional = { ...newUnit("Unconfirmed", "drive"), provisional: true },
    retired = { ...newUnit("Retired", "drive"), retired: true };
  const initial = normalizeConfig({
    schemaVersion: 3,
    units: [provisional, retired],
    sources: [],
    assignments: {},
    identifierMappings: [],
    dueDay: 10,
    days: "every",
    sync: "launch",
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(initial));
  let current!: ReturnType<typeof useQa>;
  function Probe() {
    current = useQa();
    return null;
  }
  render(
    <QaProvider>
      <ScannerLights />
      <Today />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(current.catalogReadyForScan).toBe(true));
  expect(screen.queryByRole("img", { name: "Retired scanner" })).toBeNull();
  expect(screen.queryByText("Retired")).toBeNull();
  expect(
    configuredScanners(current.config.sources, current.config.units).find(
      (unit) => unit.unitId === retired.id,
    ),
  ).toMatchObject({ retired: true });
  expect(screen.getByRole("img", { name: "Scanner model not confirmed" })).not.toHaveClass("bg-ok");
  expect(screen.queryByText("Daily missing")).toBeNull();
  // Already saved exact-unit evidence is distinct from unidentified legacy data.
  // A blanket provisional suppression would hide this printed exception.
  act(() => {
    current.addReport({
      id: "synthetic-saved-exact-drive",
      scanner: "drive",
      date: current.today,
      time: "07:05:14",
      fileName: "saved.pdf",
      sizeKb: 1,
      type: "Daily",
      suggested: "Daily",
      confidence: "certain",
      needsReview: true,
      printedStatus: "NOT OK",
      pages: 1,
      measurements: [],
      parserRevision: 2,
      identity: {
        state: "assigned",
        unitId: provisional.id,
        archiveRoot: provisional.archiveRoot,
        basis: "source",
        printed: [],
      },
    });
  });
  expect(screen.getByText("Printed NOT OK")).toBeInTheDocument();
  expect(
    screen.getByText(/Only reports already assigned to this scanner are shown/),
  ).toBeInTheDocument();
  expect(current.reports[0]).toMatchObject({
    printedStatus: "NOT OK",
    identity: { unitId: provisional.id },
  });
  expect(current.config.units.find((unit) => unit.id === provisional.id)?.provisional).toBe(true);
});
