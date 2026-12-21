import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import * as fs from "node:fs";
import * as path from "node:path";
import { setupDesktop } from "@/test/setup-desktop";
import { QaProvider, useQa } from "@/lib/qa-store";
import { SETTINGS_KEY, normalizeConfig, parseSettingsJson } from "@/lib/qa-settings";
import { newSource, newUnit } from "@/lib/qa-identity";
import { ScannerLights } from "./FolderStatus";
import { recordFolderCheck, _reset } from "@/lib/qa-logger";
import { makeBackup } from "@/lib/qa-backup";
import { pauseImports } from "@/lib/qa-import-gate";
const notices = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: notices }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType }) => options,
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/components/qa/DriveBackup", () => ({ DriveBackup: () => null }));
import { Route } from "@/routes/settings";

const Settings = (Route as unknown as { component: ComponentType }).component;
const fixtures: Awaited<ReturnType<typeof setupDesktop>>[] = [];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  pauseImports();
  notices.success.mockClear();
  notices.error.mockClear();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  for (const fixture of fixtures.splice(0)) fixture.dispose();
});
async function start() {
  const f = await setupDesktop((folders) => {
    const unit = newUnit("Old Xcite", "xcite");
    return normalizeConfig({
      schemaVersion: 3,
      units: [unit],
      sources: [newSource(unit, folders.original)],
      identifierMappings: [],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  localStorage.setItem("qa-filings", '{"r42":"Monthly","__proto__":"Other"}');
  Object.assign(window, { ctqaDesktop: f.bridge });
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <Settings />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.catalogReadyForScan).toBe(true));
  for (const button of screen.getAllByRole("button", { name: "Edit folder" }))
    fireEvent.click(button);
  for (const button of screen.getAllByRole("button", { name: /^Edit (?!folder)/ }))
    fireEvent.click(button);
  return {
    ...f,
    get qa() {
      return qa;
    },
  };
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const folder = () => screen.getByLabelText("Folder path");
const save = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ });
const pending = "Explicit folder selection pending Save";
async function choose(f: Awaited<ReturnType<typeof start>>, result: string | null | Error) {
  f.queue.push(result);
  await act(async () =>
    screen.getByRole<HTMLButtonElement>("button", { name: /^Choose existing folder/ }).click(),
  );
}
it("a chosen folder only becomes the scanner's after Save, and nothing in it or the library changes", async () => {
  const f = await start(),
    source = f.initial.sources[0]!,
    native = f.native.read(),
    sentinel = fs.readFileSync(path.join(f.folders.second, "sentinel.txt"));
  change("Scanner name", "Renamed pending");
  await choose(f, null);
  expect(folder()).toHaveValue(source.path);
  await choose(f, Error("Synthetic picker denied"));
  expect(screen.getByRole("alert")).toHaveTextContent("Synthetic picker denied");
  expect(folder()).toHaveValue(source.path);
  expect(screen.queryByText(pending)).toBeNull();
  await choose(f, f.folders.second);
  expect(folder()).toHaveValue(f.folders.second);
  expect(screen.getByText(pending)).toBeInTheDocument();
  expect(f.qa.config).toEqual(f.initial);
  expect(f.native.read()).toBe(native);
  await act(async () => save().click());
  await waitFor(() => expect(f.qa.config.sources[0]?.path).toBe(f.folders.second));
  expect(screen.queryByText(pending)).toBeNull();
  expect(parseSettingsJson(f.native.read()).sources[0]).toMatchObject({
    id: source.id,
    path: f.folders.second,
    bindingRevision: 2,
  });
  expect(f.qa.config.units[0]).toMatchObject({
    name: "Renamed pending",
    archiveRoot: f.initial.units[0]!.archiveRoot,
  });
  expect(localStorage.getItem("qa-filings")).toBe('{"r42":"Monthly","__proto__":"Other"}');
  expect(fs.existsSync(f.library)).toBe(false);
  expect(fs.readdirSync(f.folders.second)).toEqual(["sentinel.txt"]);
  expect(fs.readFileSync(path.join(f.folders.second, "sentinel.txt"))).toEqual(sentinel);
});
it("Cancel puts the saved folder back, and a failed save keeps the chosen one", async () => {
  const f = await start(),
    native = f.native.read();
  await choose(f, f.folders.second);
  fireEvent.click(screen.getByRole("button", { name: "Cancel changes" }));
  expect(folder()).toHaveValue(f.folders.original);
  expect(screen.queryByText(pending)).toBeNull();
  await choose(f, f.folders.second);
  f.bridge.compareSettings = vi.fn(async () => {
    throw Error("Synthetic native refusal");
  });
  await act(async () => save().click());
  expect(await screen.findByText(pending)).toBeInTheDocument();
  expect(folder()).toHaveValue(f.folders.second);
  expect(f.qa.config).toEqual(f.initial);
  expect(f.native.read()).toBe(native);
  expect(notices.success).not.toHaveBeenCalled();
});
it("pressing Save twice writes once", async () => {
  const f = await start();
  await choose(f, f.folders.second);
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => {
      release = done;
    }),
    original = f.bridge.compareSettings!,
    compare = vi.fn(async (expected: string | null, next: string | null) => {
      await gate;
      await original(expected, next);
    });
  f.bridge.compareSettings = compare;
  const button = save();
  try {
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(compare).toHaveBeenCalledTimes(1));
    expect(f.qa.config).toEqual(f.initial);
  } finally {
    await act(async () => release());
  }
  await waitFor(() => expect(f.qa.config.sources[0]?.path).toBe(f.folders.second));
  expect(compare).toHaveBeenCalledTimes(1);
  expect(notices.success).toHaveBeenCalledTimes(1);
});
it("a folder chosen while the settings changed elsewhere is not used", async () => {
  const f = await start();
  let release: (value: string) => void = () => {};
  f.bridge.pickSetupFolder = () =>
    new Promise<string>((done) => {
      release = done;
    });
  act(() => screen.getByRole<HTMLButtonElement>("button", { name: /^Choose existing/ }).click());
  await act(async () => f.qa.saveConfig({ ...f.qa.config, dueDay: 12 }));
  await act(async () => release(f.folders.second));
  expect(screen.getByRole("alert")).toHaveTextContent("choose again");
  expect(folder()).toHaveValue(f.folders.original);
});
it("refuses to choose a folder in a desktop build that cannot, and keeps pending edits", async () => {
  const f = await start();
  change("Scanner name", "Renamed pending");
  delete f.bridge.pickSetupFolder;
  await choose(f, f.folders.second);
  expect(screen.getByRole("alert")).toHaveTextContent(/Update the desktop app/);
  expect(screen.getByLabelText("Scanner name")).toHaveValue("Renamed pending");
});
it("browser registers a folderless scanner as metadata only", async () => {
  const f = await setupDesktop(() =>
    normalizeConfig({
      schemaVersion: 3,
      units: [],
      sources: [],
      assignments: {},
      identifierMappings: [],
      dueDay: 10,
      days: "every",
      sync: "launch",
    }),
  );
  fixtures.push(f);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  const native = f.native.read();
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <Settings />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.settingsReady).toBe(true));
  expect(screen.getByText(/choose its report folders/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Browser Xcite");
  change("Scanner model", "xcite");
  await act(async () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click());
  await waitFor(() => expect(qa.config.units).toHaveLength(1));
  expect(qa.config.sources[0]?.path).toBe("");
  expect(fs.existsSync(f.library)).toBe(false);
  expect(f.native.read()).toBe(native);
  expect(notices.success).toHaveBeenCalledWith(
    "Scanner settings registered in this browser. No computer folders were created or granted access.",
  );
});
it("legacy display rename exposes the naming distinction and does not move or create historical folders", async () => {
  const f = await setupDesktop((folders) => {
    const unit = newUnit("MDP Building", "drive");
    return normalizeConfig({
      schemaVersion: 3,
      units: [unit],
      sources: [newSource(unit, folders.original)],
      identifierMappings: [],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  Object.assign(window, { ctqaDesktop: f.bridge });
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <Settings />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.settingsReady).toBe(true));
  expect(screen.getByText(/Renaming does not move saved reports/)).toBeInTheDocument();
  const root = f.initial.units[0]!.archiveRoot;
  change("Scanner name", "CT Drive");
  await act(async () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click());
  await waitFor(() => expect(qa.config.units[0]?.name).toBe("CT Drive"));
  expect(qa.config.units[0]?.archiveRoot).toBe(root);
  expect(fs.existsSync(f.library)).toBe(false);
  expect(screen.getByText(`Saved-copy root: QA Library / ${root}`)).toBeInTheDocument();
});
it("metadata Restore retains names/filings/paths but clears prior session reachability until an actual fresh check", async () => {
  const f = await setupDesktop((folders) => {
    const unit = newUnit("Restored Xcite", "xcite");
    return normalizeConfig({
      schemaVersion: 3,
      units: [unit],
      sources: [newSource(unit, folders.original)],
      assignments: {},
      identifierMappings: [],
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  _reset();
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  localStorage.setItem("qa-filings", '{"r42":"Monthly"}');
  Object.assign(window, { ctqaDesktop: f.bridge });
  recordFolderCheck(f.initial.sources[0]!, true);
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <Settings />
      <ScannerLights />
      <Probe />
    </QaProvider>,
  );
  await screen.findByRole("img", { name: "All folder checks succeeded" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Backup & recovery" }));
  fireEvent.click(screen.getByRole("tab", { name: "Backup & recovery" }));
  expect(screen.getByRole("heading", { name: "Settings and filing decisions only" })).toBeVisible();
  expect(screen.getByText(/excludes report PDFs and passwords/)).toBeVisible();
  const backup = makeBackup({ r42: "Daily" }, { ...f.initial, dueDay: 19 });
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Restore backup"), {
      target: { files: [{ text: async () => JSON.stringify(backup) }] },
    }),
  );
  await waitFor(() => expect(notices.success).toHaveBeenCalledWith("Restored 1 filing decisions"));
  expect(await screen.findByRole("img", { name: "Folder checks pending" })).not.toHaveClass(
    "bg-ok",
  );
  expect(qa.config.sources).toEqual(f.initial.sources);
  expect(qa.overrides["r42"]).toBe("Daily");
  expect(fs.existsSync(f.library)).toBe(false);
  act(() => recordFolderCheck(qa.config.sources[0]!, true));
  expect(screen.getByRole("img", { name: "All folder checks succeeded" })).toBeInTheDocument();
  _reset();
});
