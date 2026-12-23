import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { recordFolderCheck, getConnection, _reset } from "@/lib/qa-logger";
import { DEFAULT, SETTINGS_KEY, normalizeConfig, configuredScanners } from "@/lib/qa-settings";
import { QaProvider, useQa } from "@/lib/qa-store";
import { newUnit, newSource } from "@/lib/qa-identity";
import { ScannerLights } from "./FolderStatus";
import { scannerConnection } from "./ScannerConnection";
import { pauseImports } from "@/lib/qa-import-gate";
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  _reset();
});

it("shows a failed intake folder even when another folder for the scanner is reachable", async () => {
  const unit = { ...newUnit("Main scanner", "edge"), provisional: true };
  const first = newSource(unit, "C:/QA"),
    second = { ...newSource(unit, "E:/QA"), name: "Alternate intake" };
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify(
      normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        assignments: {},
        sources: [first, second],
      }),
    ),
  );
  recordFolderCheck(first, true);

  render(
    <QaProvider>
      <ScannerLights />
    </QaProvider>,
  );
  expect(await screen.findByText("Main scanner")).toBeInTheDocument();
  expect(screen.queryByText("Alternate intake")).not.toBeInTheDocument();
  expect(await screen.findByRole("img", { name: "Folder checks pending" })).toBeInTheDocument();

  expect(screen.getByText("Not checked")).toBeVisible();
  act(() => recordFolderCheck(second, false));
  expect(screen.getByRole("img", { name: "A folder check failed" })).toBeInTheDocument();

  expect(screen.getByText("Check failed")).toBeVisible();
  act(() => recordFolderCheck(second, true));
  expect(screen.getByRole("img", { name: "All folder checks succeeded" })).toBeInTheDocument();
  expect(screen.getByText("Connected")).toBeVisible();
  expect(document.querySelector("time")).toBeNull();
});

it.each(["provisional", "unknown"] as const)(
  "%s model does not mask exact checked folder access or change identity confirmation",
  async (mode) => {
    const base = newUnit("Synthetic scanner", "edge");
    const { model: _model, ...withoutModel } = base;
    const unit = { ...(mode === "unknown" ? withoutModel : base), provisional: true };
    const source = newSource(base, "/synthetic/checked");
    if (mode === "unknown") delete source.scanner;
    const config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 3,
      units: [unit],
      sources: [source],
      assignments: {},
      identifierMappings: [],
    });
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
    let qa!: ReturnType<typeof useQa>;
    function Probe() {
      qa = useQa();
      return null;
    }
    render(
      <QaProvider>
        <ScannerLights />
        <Probe />
      </QaProvider>,
    );
    await waitFor(() => expect(qa.catalogReadyForScan).toBe(true));
    expect(screen.getByText("Not checked")).toBeVisible();
    act(() => recordFolderCheck(source, true));
    expect(screen.getByRole("img", { name: "All folder checks succeeded" })).toHaveClass("bg-ok");
    expect(screen.getByText("Connected")).toBeVisible();
    expect(qa.config.units[0]).toEqual(config.units[0]);
    expect(qa.config.assignments).toEqual({});
    const checked = getConnection(),
      group = configuredScanners(qa.config.sources, qa.config.units)[0]!;
    expect(scannerConnection(group, checked, true)).toMatchObject({
      state: "paused",
      label: "Folder access paused",
    });
    expect(scannerConnection({ ...group, retired: true }, checked, false)).toMatchObject({
      state: "unchecked",
      label: "Retired scanner",
    });
    expect(scannerConnection({ ...group, folders: [] }, checked, false)).toMatchObject({
      state: "unchecked",
      label: "No intake folder selected",
    });
    // Exact recorded path/kind keys cannot be reused by another binding.
    expect(
      scannerConnection(
        { ...group, folders: [{ ...source, path: "/synthetic/other" }] },
        checked,
        false,
      ).state,
    ).toBe("unchecked");
    expect(
      scannerConnection({ ...group, folders: [{ ...source, kind: "network" }] }, checked, false)
        .state,
    ).toBe("unchecked");
    await act(async () => {
      await qa.saveConfig({ ...qa.config, sources: [{ ...source, path: "/synthetic/rebound" }] });
    });
    expect(qa.config.sources[0]?.bindingRevision).toBe(2);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.getByText("Not checked")).toBeVisible();
    expect(qa.config.units[0]).toEqual(config.units[0]);
    act(() => recordFolderCheck(qa.config.sources[0]!, false));
    expect(screen.getByText("Check failed")).toBeVisible();
    expect(screen.getByRole("img", { name: "A folder check failed" })).not.toHaveClass("bg-ok");
  },
);

it("ignores stale reachability for disabled folders and exposes an all-disabled indicator", () => {
  const unit = newUnit("Synthetic", "edge");
  const active = newSource(unit, "C:/Synthetic"),
    disabled = { ...newSource(unit, "Z:/Synthetic"), enabled: false };
  recordFolderCheck(active, true);
  recordFolderCheck(disabled, false);
  const group = configuredScanners([active, disabled], [unit])[0]!;
  expect(scannerConnection(group, getConnection(), false).state).toBe("reachable");
  expect(scannerConnection({ ...group, folders: [disabled] }, getConnection(), false)).toEqual({
    state: "disabled",
    label: "All folders disabled",
  });
});

it("summarizes only successful folder checks and shows a newly failed scanner by name", async () => {
  const first = newUnit("Room A", "flash"),
    second = newUnit("Room B", "drive");
  const a = newSource(first, "C:/A"),
    b = newSource(second, "C:/B");
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify(
      normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [first, second],
        assignments: {},
        sources: [a, b],
      }),
    ),
  );
  render(
    <QaProvider>
      <ScannerLights />
    </QaProvider>,
  );
  await screen.findByText("Room A");
  act(() => recordFolderCheck(a, true));
  expect(screen.queryByText(/Folder checks passed/)).toBeNull();
  act(() => recordFolderCheck(b, true));
  expect(await screen.findByText("Folder checks passed · 2 scanners")).toBeVisible();
  act(() => recordFolderCheck(b, false));
  expect(screen.queryByText(/Folder checks passed/)).toBeNull();
  expect(screen.getByText("Room B").closest("li")).toHaveTextContent("Check failed");
});
