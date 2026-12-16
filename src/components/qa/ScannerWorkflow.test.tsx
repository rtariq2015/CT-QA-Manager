import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setupDesktop } from "@/test/setup-desktop";
import { QaProvider, useQa } from "@/lib/qa-store";
import {
  SETTINGS_KEY,
  normalizeConfig,
  parseSettingsJson,
  configuredScanners,
  activeConfiguredScanners,
} from "@/lib/qa-settings";
import { newUnit, newSource, identityReport } from "@/lib/qa-identity";
import { parseSiemensPages } from "@/lib/qa-parser";
import { importsReady, pauseImports } from "@/lib/qa-import-gate";
import { REPORT_PARSER_REVISION } from "@/lib/qa-parser-upgrade";
import { ScannerLights } from "./FolderStatus";
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType }) => options,
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/components/qa/DriveBackup", () => ({ DriveBackup: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { Route as SettingsRoute } from "@/routes/settings";
import { Route as TodayRoute } from "@/routes/index";
const Settings = (SettingsRoute as unknown as { component: ComponentType }).component;
const Today = (TodayRoute as unknown as { component: ComponentType }).component;
const fixtures: Awaited<ReturnType<typeof setupDesktop>>[] = [];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  for (const fixture of fixtures.splice(0)) fixture.dispose();
});
async function start(provisional = false, extraFolder = false) {
  const f = await setupDesktop((folders) => {
    const unit = {
      ...newUnit("Old Xcite", "xcite"),
      ...(provisional ? { provisional: true } : {}),
    };
    return normalizeConfig({
      schemaVersion: 3,
      units: [unit],
      sources: [
        newSource(unit, folders.original),
        ...(extraFolder
          ? [{ ...newSource(unit, folders.second, "network"), user: "synthetic-user" }]
          : []),
      ],
      assignments: {},
      identifierMappings: [],
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  // Existing-folder metadata remains available even when managed durability is unavailable.
  f.bridge.setupCapabilities = async () => ({
    existing: true,
    managed: "unavailable",
    reason: "Synthetic managed creation unavailable",
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  localStorage.setItem("qa-filings", '{"__proto__":"Other"}');
  Object.assign(window, { ctqaDesktop: f.bridge });
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  const view = render(
    <QaProvider>
      <div data-testid="settings">
        <Settings />
      </div>
      <div data-testid="today">
        <Today />
      </div>
      <ScannerLights />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.catalogReadyForScan).toBe(true));
  return {
    ...f,
    view,
    get qa() {
      return qa;
    },
  };
}
const page = () => within(screen.getByTestId("settings"));
const card = (id: string) =>
  within(document.querySelector<HTMLElement>(`section[data-unit-id="${id}"]`)!);
async function save() {
  await act(async () =>
    page()
      .getByRole<HTMLButtonElement>("button", { name: /^Save$/ })
      .click(),
  );
}
function change(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}
it("one Save adds a same-model scanner and existing folder; rename/removal update Today and header without losing reports or filing history", async () => {
  const f = await start(),
    old = f.initial.units[0]!,
    source = f.initial.sources[0]!;
  const parsed = parseSiemensPages(
    [
      { page: 1, lines: ["Product Name SOMATOM X.cite"] },
      {
        page: 2,
        lines: [
          "Summary",
          "Noise (IEC Constancy) 11/11/2026 7:05:14 AM Not OK",
          "Homogeneity (IEC Constancy) 11/11/2026 7:05:15 AM OK",
        ],
      },
    ],
    "same.pdf",
    1,
  );
  const report = identityReport(
    { ...parsed, parserRevision: REPORT_PARSER_REVISION },
    "a".repeat(64),
    f.initial,
    { unitId: old.id },
  );
  act(() => {
    f.qa.addReport(report);
  });
  await act(async () => {
    expect(await f.qa.file(report.id, "Monthly")).toBe(true);
  });
  const reports = f.qa.reports,
    history = f.qa.history,
    filings = localStorage.getItem("qa-filings"),
    sentinel = readFileSync(join(f.folders.second, "sentinel.txt"));
  fireEvent.click(page().getByRole("button", { name: "Add scanner" }));
  const id = [...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!.dataset[
    "unitId"
  ]!;
  expect(id).not.toBe(old.id);
  change(card(id).getByLabelText("Scanner name"), "New Xcite");
  change(card(id).getByLabelText("Scanner model"), "xcite");
  f.queue.push(f.folders.second);
  await act(async () =>
    card(id)
      .getByRole<HTMLButtonElement>("button", { name: /^Choose existing folder/ })
      .click(),
  );
  expect(f.qa.config.units).toHaveLength(1);
  await save();
  expect(f.qa.config.units).toHaveLength(2);
  expect(parseSettingsJson(f.native.read()).sources[1]).toMatchObject({
    unitId: id,
    path: f.folders.second,
    bindingRevision: 1,
  });
  expect(f.qa.config.units[0]?.archiveRoot).toBe(old.archiveRoot);
  expect(f.qa.config.units[1]?.archiveRoot).not.toBe(old.archiveRoot);
  expect(f.bridge.previewSetup).not.toHaveBeenCalled();
  expect(f.bridge.beginSetup).not.toHaveBeenCalled();
  expect(existsSync(f.library)).toBe(false);
  expect(readFileSync(join(f.folders.second, "sentinel.txt"))).toEqual(sentinel);
  change(card(old.id).getByLabelText("Scanner name"), "Renamed old Xcite");
  expect(within(screen.getByTestId("today")).queryByText("Renamed old Xcite")).toBeNull();
  await save();
  expect(within(screen.getByTestId("today")).getByText("Renamed old Xcite")).toBeInTheDocument();
  const lights = within(screen.getByRole("list", { name: "Scanner folder connections" }));
  expect(lights.getByText("Renamed old Xcite")).toBeInTheDocument();
  expect(lights.getByText("New Xcite")).toBeInTheDocument();
  expect(
    importsReady({
      sourceId: source.id!,
      unitId: old.id,
      bindingRevision: source.bindingRevision!,
    }),
  ).toBe(true);
  fireEvent.click(card(old.id).getByRole("button", { name: "Remove scanner" }));
  expect(f.qa.config.units[0]?.retired).not.toBe(true);
  await save();
  expect(f.qa.config.units[0]).toEqual({ ...old, name: "Renamed old Xcite", retired: true });
  expect(f.qa.config.sources.some((item) => item.unitId === old.id)).toBe(false);
  expect(within(screen.getByTestId("today")).queryByText("Renamed old Xcite")).toBeNull();
  expect(lights.queryByText("Renamed old Xcite")).toBeNull();
  expect(lights.getByText("New Xcite")).toBeInTheDocument();
  expect(
    importsReady({
      sourceId: source.id!,
      unitId: old.id,
      bindingRevision: source.bindingRevision!,
    }),
  ).toBe(false);
  expect(f.qa.reports).toEqual(reports);
  expect(f.qa.history).toEqual(history);
  expect(localStorage.getItem("qa-filings")).toBe(filings);
  expect(f.qa.reports[0]).toMatchObject({
    id: report.id,
    printedStatus: "NOT OK",
    identity: { unitId: old.id },
  });
  expect(configuredScanners(f.qa.config.sources, f.qa.config.units)).toHaveLength(2);
  expect(activeConfiguredScanners(f.qa.config.sources, f.qa.config.units)).toHaveLength(1);
});
it("cancelled and refused scanner saves preserve committed IDs, paths and views", async () => {
  const f = await start(),
    before = f.native.read(),
    old = f.initial.units[0]!;
  fireEvent.click(card(old.id).getByRole("button", { name: "Remove scanner" }));
  fireEvent.click(page().getByRole("button", { name: "Cancel pending changes" }));
  expect(card(old.id).getByLabelText("Scanner name")).toHaveValue(old.name);
  change(card(old.id).getByLabelText("Scanner name"), "Pending rename");
  change(card(old.id).getByLabelText("Folder path"), f.folders.second);
  f.bridge.compareSettings = vi.fn(async () => {
    throw Error("Synthetic native refusal");
  });
  await save();
  expect(f.native.read()).toBe(before);
  expect(f.qa.config).toEqual(f.initial);
  expect(card(old.id).getByLabelText("Scanner name")).toHaveValue("Pending rename");
  expect(within(screen.getByTestId("today")).getByText(old.name)).toBeInTheDocument();
  expect(
    screen
      .getAllByRole("alert")
      .some((alert) => alert.textContent?.includes("Synthetic native refusal")),
  ).toBe(true);
});
it("unrelated Save leaves a legacy unit provisional; explicit card model action confirms it once without assigning legacy reports", async () => {
  const f = await start(true),
    old = f.initial.units[0]!;
  const legacy = parseSiemensPages(
    [
      { page: 1, lines: ["Product Name SOMATOM X.cite"] },
      {
        page: 2,
        lines: [
          "Summary",
          "Noise (IEC Constancy) 11/11/2026 7:05:14 AM Not OK",
          "Homogeneity (IEC Constancy) 11/11/2026 7:05:15 AM OK",
        ],
      },
    ],
    "legacy.pdf",
    1,
  );
  act(() => {
    f.qa.addReport({ ...legacy, parserRevision: REPORT_PARSER_REVISION });
  });
  change(card(old.id).getByLabelText("Scanner name"), "Legacy scanner");
  await save();
  expect(f.qa.config.units[0]?.provisional).toBe(true);
  change(card(old.id).getByLabelText("Scanner model"), "drive");
  await save();
  expect(f.qa.config.units[0]).toMatchObject({
    id: old.id,
    model: "drive",
    provisional: false,
    archiveRoot: old.archiveRoot,
  });
  expect(f.qa.config.sources[0]?.scanner).toBe("drive");
  expect(f.qa.config.assignments).toEqual({});
  expect(f.qa.reports[0]?.id).toBe(legacy.id);
  expect(f.qa.reports[0]?.identity?.state).not.toBe("assigned");
  expect(
    within(screen.getByTestId("today")).getByText(/saved reports have unresolved scanner identity/),
  ).toBeInTheDocument();
});

it.each(["new", "provisional"] as const)(
  "%s model choice remains editable before Save and after a refused native save",
  async (mode) => {
    const f = await start(mode === "provisional");
    const before = f.native.read();
    let id = f.initial.units[0]!.id;
    if (mode === "new") {
      fireEvent.click(page().getByRole("button", { name: "Add scanner" }));
      id = [...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!.dataset[
        "unitId"
      ]!;
    }
    const model = () => card(id).getByLabelText("Scanner model");
    expect(model()).toBeEnabled();
    change(model(), "drive");
    expect(model()).toBeEnabled();
    change(model(), "edge");
    expect(model()).toHaveValue("edge");
    const nativeCompare = f.bridge.compareSettings!;
    f.bridge.compareSettings = vi.fn(async () => {
      throw Error("Synthetic native refusal before publication");
    });
    await save();
    expect(f.native.read()).toBe(before);
    expect(f.qa.config).toEqual(f.initial);
    expect(f.qa.settingsReady).toBe(true);
    expect(model()).toBeEnabled();
    change(model(), "xcite");
    expect(model()).toHaveValue("xcite");
    f.bridge.compareSettings = nativeCompare;
    await save();
    expect(f.qa.config.units.find((unit) => unit.id === id)).toMatchObject({
      id,
      model: "xcite",
      provisional: false,
    });
    expect(model()).toBeDisabled();
    expect(f.bridge.beginSetup).not.toHaveBeenCalled();
  },
);
it("only primary folder is outside Advanced; extra network folder retains its binding/login controls and can be edited and disconnected there", async () => {
  const f = await start(false, true),
    unit = f.initial.units[0]!,
    primary = f.initial.sources[0]!,
    extra = f.initial.sources[1]!;
  const row = () => document.querySelector<HTMLElement>(`[data-source-id="${extra.id}"]`)!;
  const primaryRow = document.querySelector<HTMLElement>(`[data-source-id="${primary.id}"]`)!;
  const details = row().closest("details")!;
  expect(details).not.toHaveAttribute("open");
  expect(primaryRow.closest("details")).toBeNull();
  expect(within(row()).getByLabelText("Folder path")).not.toBeVisible();
  expect(
    card(unit.id)
      .getAllByLabelText("Folder path")
      .filter((input) => !input.closest("details")),
  ).toHaveLength(1);
  fireEvent.click(within(details).getByText("Advanced scanner details & additional folders"));
  expect(details).toHaveAttribute("open");
  expect(within(primaryRow).getByLabelText("Folder path")).toBeVisible();
  expect(within(row()).getByLabelText("Folder path")).toBeVisible();
  expect(card(unit.id).getAllByRole("textbox", { name: "Folder path" })).toHaveLength(2);
  expect(within(row()).getByLabelText("Username")).toHaveValue("synthetic-user");
  change(within(row()).getByLabelText("Password"), "synthetic-unsaved-password");
  expect(within(row()).getByRole("button", { name: "Save network login" })).toBeEnabled();
  change(within(row()).getByLabelText("Folder path"), f.folders.extra);
  expect(within(row()).getByRole("button", { name: "Save network login" })).toBeDisabled();
  await save();
  expect(f.qa.config.sources[0]).toEqual(primary);
  expect(f.qa.config.sources[1]).toMatchObject({
    id: extra.id,
    unitId: unit.id,
    bindingRevision: 2,
    path: f.folders.extra,
    kind: "network",
    user: "synthetic-user",
  });
  expect(f.bridge.saveLogin).not.toHaveBeenCalled();
  expect(
    [...document.querySelectorAll<HTMLElement>("[data-source-id]")].map(
      (item) => item.dataset["sourceId"],
    ),
  ).toEqual([primary.id, extra.id]);
  fireEvent.click(within(row()).getByRole("button", { name: /^Disconnect folder/ }));
  expect(f.qa.config.sources).toHaveLength(2);
  await save();
  expect(f.qa.config.sources).toEqual([primary]);
  expect(f.qa.config.units).toEqual(f.initial.units);
  expect(readFileSync(join(f.folders.second, "sentinel.txt"), "utf8")).toBe(
    "synthetic source bytes remain unchanged",
  );
  expect(readFileSync(join(f.folders.extra, "sentinel.txt"), "utf8")).toBe(
    "synthetic source bytes remain unchanged",
  );
});
