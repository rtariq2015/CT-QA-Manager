import { swatches, withScannerColors } from "@/lib/qa-scanner-colors";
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
import { getLog, exportDiagnostic } from "@/lib/qa-logger";
import { qaWritesHeld } from "@/lib/qa-write-barrier";
import { REPORT_PARSER_REVISION } from "@/lib/qa-parser-upgrade";
import { ScannerLights } from "./FolderStatus";
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType }) => options,
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/components/qa/DriveBackup", () => ({ DriveBackup: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
import { toast } from "sonner";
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
  for (const button of screen.getAllByRole("button", { name: "Edit folder" }))
    fireEvent.click(button);
  for (const button of screen.getAllByRole("button", { name: /^Edit (?!folder)/ }))
    fireEvent.click(button);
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
  expect(parseSettingsJson(f.native.read()).units.map((u) => u.color)).toEqual([
    swatches.Blue,
    swatches.Orange,
  ]);
  expect(f.qa.config.units[0]?.archiveRoot).toBe(old.archiveRoot);
  expect(f.qa.config.units[1]?.archiveRoot).not.toBe(old.archiveRoot);
  expect(existsSync(f.library)).toBe(false);
  expect(readFileSync(join(f.folders.second, "sentinel.txt"))).toEqual(sentinel);
  fireEvent.click(card(old.id).getByRole("button", { name: "Edit Old Xcite" }));
  change(card(old.id).getByLabelText("Scanner name"), "Renamed old Xcite");
  change(card(old.id).getByLabelText("Expected days"), "weekdays");
  change(card(old.id).getByLabelText("Holiday or day off"), "2026-12-25");
  fireEvent.click(card(old.id).getByRole("button", { name: "Exclude date" }));
  fireEvent.click(card(old.id).getByRole("button", { name: "Pink" }));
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
  expect(f.qa.config.units[0]).toEqual({
    ...old,
    name: "Renamed old Xcite",
    retired: true,
    color: swatches.Pink,
    dailyHistory: [{ before: f.qa.today, mode: "every" }],
    dailyPlan: { mode: "weekdays", excluded: ["2026-12-25"] },
  });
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
it("opens manager details on demand and shows activity separately from review", async () => {
  const f = await start();
  const today = within(screen.getByTestId("today"));
  expect(today.queryByText(/Last new report saved here/)).toBeNull();
  fireEvent.click(today.getByText(/Manager checklist/));
  expect(await today.findByText(/Last new report saved here/)).toBeInTheDocument();
  expect(today.getByText(/Last successful access/)).toBeInTheDocument();
  expect(today.getByText("Review outstanding items")).toBeInTheDocument();
  expect(f.qa.config).toEqual(f.initial);
});
it("cancelled and refused scanner saves preserve committed IDs, paths and views", async () => {
  const f = await start(),
    before = f.native.read(),
    old = f.initial.units[0]!;
  fireEvent.click(card(old.id).getByRole("button", { name: "Remove scanner" }));
  fireEvent.click(page().getByRole("button", { name: "Cancel changes" }));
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
    within(screen.getByTestId("today")).getByText(/not matched to a\s+scanner yet/),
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
  },
);
it("all folders are outside Advanced and retain binding/login controls when edited and disconnected", async () => {
  const f = await start(false, true),
    unit = f.initial.units[0]!,
    primary = f.initial.sources[0]!,
    extra = f.initial.sources[1]!;
  const row = () => document.querySelector<HTMLElement>(`[data-source-id="${extra.id}"]`)!;
  const primaryRow = document.querySelector<HTMLElement>(`[data-source-id="${primary.id}"]`)!;
  expect(row().closest("details")).toBeNull();
  expect(primaryRow.closest("details")).toBeNull();
  expect(within(primaryRow).getByLabelText("Folder path")).toBeVisible();
  expect(within(row()).getByLabelText("Folder path")).toBeVisible();
  expect(card(unit.id).getAllByRole("textbox", { name: "Folder path" })).toHaveLength(2);
  expect(within(row()).getByLabelText("Username")).toHaveValue("synthetic-user");
  fireEvent.click(within(row()).getByText("Saved login options"));
  change(within(row()).getByLabelText("Password"), "synthetic-unsaved-password");
  expect(within(row()).getByRole("button", { name: "Connect & Save" })).toBeEnabled();
  change(within(row()).getByLabelText("Folder path"), f.folders.extra);
  expect(f.bridge.saveLogin).not.toHaveBeenCalled();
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
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("password is not saved yet"),
  );
  expect(
    [...document.querySelectorAll<HTMLElement>("[data-source-id]")].map(
      (item) => item.dataset["sourceId"],
    ),
  ).toEqual([primary.id, extra.id]);
  fireEvent.click(within(row()).getByRole("button", { name: /^Disconnect folder/ }));
  expect(f.qa.config.sources).toHaveLength(2);
  await save();
  expect(f.qa.config.sources).toEqual([primary]);
  expect(f.qa.config.units).toEqual(withScannerColors(f.initial.units));
  expect(readFileSync(join(f.folders.second, "sentinel.txt"), "utf8")).toBe(
    "synthetic source bytes remain unchanged",
  );
  expect(readFileSync(join(f.folders.extra, "sentinel.txt"), "utf8")).toBe(
    "synthetic source bytes remain unchanged",
  );
});

const secretSentinel = "SYNTHETIC-ONLY-CONNECT-SECRET";
function networkEntry(f: Awaited<ReturnType<typeof start>>, password = secretSentinel) {
  const id = f.initial.units[0]!.id;
  fireEvent.click(card(id).getByRole("button", { name: "Network" }));
  if (password) change(card(id).getByLabelText("Password"), password);
  // Deliberately enter account/path after password: ephemeral secret must survive.
  change(card(id).getByLabelText("Username"), "synthetic-account");
  change(card(id).getByLabelText("Folder path"), f.folders.second);
  return {
    id,
    sourceId: f.initial.sources[0]!.id!,
    row: () =>
      within(
        document.querySelector<HTMLElement>(`[data-source-id="${f.initial.sources[0]!.id}"]`)!,
      ),
  };
}
async function connect(id: string) {
  await act(async () =>
    card(id).getByRole<HTMLButtonElement>("button", { name: "Connect & Save" }).click(),
  );
}
function secretNotPersisted() {
  for (let i = 0; i < localStorage.length; i++)
    expect(localStorage.getItem(localStorage.key(i)!)).not.toContain(secretSentinel);
  expect(JSON.stringify(getLog())).not.toContain(secretSentinel);
  expect(exportDiagnostic({ app: "desktop", reports: 0, waitingInReview: 0 })).not.toContain(
    secretSentinel,
  );
}
it("Connect & Save orders actual native CAS, login and exact committed revision test, retaining field-order password only in memory", async () => {
  const f = await start(),
    selected = networkEntry(f),
    events: string[] = [];
  const compare = f.bridge.compareSettings!;
  f.bridge.compareSettings = vi.fn(async (expected, next) => {
    events.push("settings");
    await compare(expected, next);
  });
  f.bridge.saveLogin = vi.fn(async (source, password) => {
    events.push("login");
    expect(events).toEqual(["settings", "login"]);
    expect(source).toEqual(parseSettingsJson(f.native.read()).sources[0]);
    expect(source).toMatchObject({
      id: selected.sourceId,
      bindingRevision: 2,
      path: f.folders.second,
      user: "synthetic-account",
      kind: "network",
    });
    expect(password).toBe(secretSentinel);
    expect(qaWritesHeld()).toBe(true);
    expect(parseSettingsJson(f.native.read()).sources[0]?.id).toBe(source.id);
  });
  f.bridge.testFolder = vi.fn(async (source) => {
    events.push("test");
    expect(source).toEqual(parseSettingsJson(f.native.read()).sources[0]);
    expect(qaWritesHeld()).toBe(true);
    return { ok: true };
  });
  expect(page().getByText(/Connect & Save checks access/)).toBeVisible();
  const action = card(selected.id).getByRole("button", { name: "Connect & Save" });
  expect(
    card(selected.id).getByLabelText("Password").compareDocumentPosition(action) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // Unsaved path/account/password are committed by this action alone.
  await connect(selected.id);
  expect(events).toEqual(["settings", "login", "test"]);
  expect(vi.mocked(f.bridge.saveLogin).mock.calls[0]?.[0]).toEqual(f.qa.config.sources[0]);
  expect(vi.mocked(f.bridge.testFolder).mock.calls[0]?.[0]).toEqual(f.qa.config.sources[0]);
  expect(selected.row().getByRole("status")).toHaveTextContent("Settings saved. Connected.");
  expect(card(selected.id).getByLabelText("Password")).toHaveValue("");
  expect(qaWritesHeld()).toBe(false);
  secretNotPersisted();
});
it("native settings refusal saves no login and makes no connection test", async () => {
  const f = await start(),
    selected = networkEntry(f),
    before = f.native.read();
  f.bridge.compareSettings = vi.fn(async () => {
    throw Error("Synthetic refusal");
  });
  await connect(selected.id);
  expect(f.native.read()).toBe(before);
  expect(f.qa.config).toEqual(f.initial);
  expect(f.bridge.saveLogin).not.toHaveBeenCalled();
  expect(f.bridge.testFolder).not.toHaveBeenCalled();
  expect(selected.row().getByRole("alert")).toHaveTextContent("Connection was not attempted");
  expect(card(selected.id).getByLabelText("Password")).toHaveValue(secretSentinel);
  expect(qaWritesHeld()).toBe(false);
  secretNotPersisted();
});
it("login failure reports settings-only partial success, keeps password and never tests a stale login", async () => {
  const f = await start(),
    selected = networkEntry(f);
  f.bridge.saveLogin = vi.fn(async () => {
    throw Error(secretSentinel);
  });
  await connect(selected.id);
  expect(f.qa.config.sources[0]?.path).toBe(f.folders.second);
  expect(f.bridge.testFolder).not.toHaveBeenCalled();
  expect(selected.row().getByRole("alert")).toHaveTextContent(
    "Settings saved, but the network login could not be saved",
  );
  expect(selected.row().getByRole("alert")).not.toHaveTextContent(secretSentinel);
  expect(card(selected.id).getByLabelText("Password")).toHaveValue(secretSentinel);
  expect(qaWritesHeld()).toBe(false);
  secretNotPersisted();
});
it.each(["native-code", "thrown"] as const)(
  "connection %s failure stays inline with a safe reason and no raw secret",
  async (mode) => {
    const f = await start(),
      selected = networkEntry(f);
    f.bridge.testFolder = vi.fn(async () => {
      if (mode === "thrown") throw Error(secretSentinel);
      return {
        ok: false,
        error: secretSentinel,
        diagnostic: { code: "credential-conflict", nativeCode: 1219 },
      };
    });
    await connect(selected.id);
    const alert = selected.row().getByRole("alert");
    expect(alert).toHaveTextContent(
      mode === "native-code" ? "Windows error 1219" : "connection check could not be completed",
    );
    if (mode === "native-code") expect(alert).toHaveTextContent("different account");
    expect(alert).not.toHaveTextContent(secretSentinel);
    expect(card(selected.id).getByLabelText("Password")).toHaveValue("");
    expect(qaWritesHeld()).toBe(false);
    secretNotPersisted();
  },
);
it("blank password uses existing Windows/session login without resaving it", async () => {
  const f = await start(),
    selected = networkEntry(f, "");
  f.bridge.testFolder = vi.fn(async () => ({ ok: true }));
  await connect(selected.id);
  expect(f.bridge.saveLogin).not.toHaveBeenCalled();
  expect(f.bridge.testFolder).toHaveBeenCalledWith(f.qa.config.sources[0]);
  expect(selected.row().getByRole("status")).toHaveTextContent("Connected");
});
it.each([true, false])(
  "deferred login/test excludes writers and UI for entire sequence; settled result %s releases hold",
  async (ok) => {
    const f = await start(),
      selected = networkEntry(f),
      phases: string[] = [];
    let releaseLogin!: () => void, releaseTest!: () => void;
    const loginGate = new Promise<void>((resolve) => {
        releaseLogin = resolve;
      }),
      testGate = new Promise<void>((resolve) => {
        releaseTest = resolve;
      });
    f.bridge.saveLogin = vi.fn(async () => {
      phases.push("login");
      await loginGate;
    });
    f.bridge.testFolder = vi.fn(async () => {
      phases.push("test");
      await testGate;
      return { ok, diagnostic: { code: "folder-access-denied", nativeCode: 5 } };
    });
    const reconnect = vi.fn();
    window.addEventListener("ctqa:reconnect", reconnect);
    try {
      act(() =>
        card(selected.id)
          .getByRole<HTMLButtonElement>("button", { name: "Connect & Save" })
          .click(),
      );
      await waitFor(() => expect(phases).toEqual(["login"]));
      expect(qaWritesHeld()).toBe(true);
      expect(importsReady()).toBe(false);
      await act(async () => {
        await expect(f.qa.saveConfig(f.qa.config)).rejects.toThrow("WRITE_BUSY");
      });
      expect(page().getByRole("button", { name: "Add scanner" })).toBeDisabled();
      expect(card(selected.id).getByRole("button", { name: /^Edit/ })).toBeDisabled();
      expect(card(selected.id).getByLabelText("Folder path")).toBeDisabled();
      expect(page().getByRole("button", { name: "Cancel changes" })).toBeDisabled();
      expect(reconnect).not.toHaveBeenCalled();
      card(selected.id).getByRole<HTMLButtonElement>("button", { name: "Connect & Save" }).click();
      await act(async () => releaseLogin());
      await waitFor(() => expect(phases).toEqual(["login", "test"]));
      expect(qaWritesHeld()).toBe(true);
      expect(reconnect).not.toHaveBeenCalled();
      await act(async () => {
        await expect(f.qa.saveConfig(f.qa.config)).rejects.toThrow("WRITE_BUSY");
      });
      await act(async () => releaseTest());
      await waitFor(() => expect(qaWritesHeld()).toBe(false));
      expect(f.bridge.saveLogin).toHaveBeenCalledTimes(1);
      expect(f.bridge.testFolder).toHaveBeenCalledTimes(1);
      expect(reconnect).toHaveBeenCalledTimes(ok ? 1 : 0);
    } finally {
      releaseLogin();
      releaseTest();
      window.removeEventListener("ctqa:reconnect", reconnect);
    }
  },
);
it("compact rows show one editor; switching and adding preserve other pending edits until explicit all-settings Save", async () => {
  const f = await start(),
    oldId = f.initial.units[0]!.id;
  change(card(oldId).getByLabelText("Scanner name"), "Pending old name");
  fireEvent.click(page().getByRole("button", { name: "Add scanner" }));
  const newCard = [...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!,
    newId = newCard.dataset["unitId"]!;
  change(card(newId).getByLabelText("Scanner name"), "Pending new name");
  change(card(newId).getByLabelText("Scanner model"), "xcite");
  expect(card(oldId).getByLabelText("Scanner name")).not.toBeVisible();
  expect(page().getAllByRole("textbox", { name: "Scanner name" })).toHaveLength(1);
  expect(f.qa.config).toEqual(f.initial);
  fireEvent.click(card(oldId).getByRole("button", { name: "Edit Pending old name" }));
  expect(card(oldId).getByLabelText("Scanner name")).toHaveValue("Pending old name");
  expect(card(newId).getByLabelText("Scanner name")).not.toBeVisible();
  expect(f.qa.config.units).toHaveLength(1);
  await save();
  expect(f.qa.config.units.map((unit) => unit.name)).toEqual([
    "Pending old name",
    "Pending new name",
  ]);
});

it("connects two new network scanners in portable mode without a separate Save", async () => {
  window.ctqaPortableEnabled = true;
  try {
    const f = await start();
    for (const model of ["flash", "drive"]) {
      fireEvent.click(page().getByRole("button", { name: "Add scanner" }));
      const id = [...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!
        .dataset["unitId"]!;
      change(card(id).getByLabelText("Scanner name"), "Synthetic " + model);
      change(card(id).getByLabelText("Scanner model"), model);
      fireEvent.click(card(id).getByRole("button", { name: "Network" }));
      change(card(id).getByLabelText("Server name or IP address"), model + ".invalid");
      change(card(id).getByLabelText("Shared folder and optional subfolder"), "QA");
      change(card(id).getByLabelText("Username"), "fixture");
      change(card(id).getByLabelText("Password"), secretSentinel);
      fireEvent.click(card(id).getByLabelText("Remember password on this computer"));
      await connect(id);
      const saved = f.qa.config.sources.at(-1)!;
      expect(saved).toMatchObject({ unitId: id, user: "fixture" });
      expect(f.bridge.saveLogin).toHaveBeenLastCalledWith(saved, secretSentinel, true);
      expect(f.bridge.testFolder).toHaveBeenLastCalledWith(saved);
      expect(f.native.read()).not.toContain("fixture");
      secretNotPersisted();
    }
  } finally {
    Reflect.deleteProperty(window, "ctqaPortableEnabled");
  }
});

it("recovers from a temporarily busy settings writer before a single login and check", async () => {
  const f = await start(),
    selected = networkEntry(f);
  vi.mocked(f.bridge.compareSettings!).mockRejectedValueOnce(
    new Error("Another settings transaction is active"),
  );
  await connect(selected.id);
  await waitFor(() => expect(qaWritesHeld()).toBe(false));
  expect(f.bridge.saveLogin).toHaveBeenCalledTimes(1);
  expect(f.bridge.testFolder).toHaveBeenCalledTimes(1);
  expect(f.bridge.testFolder).toHaveBeenCalledWith(parseSettingsJson(f.native.read()).sources[0]);
  secretNotPersisted();
});

it("explains overlapping scanner folders before attempting a login", async () => {
  const f = await start(),
    selected = networkEntry(f);
  fireEvent.click(page().getByRole("button", { name: "Add scanner" }));
  const id = [...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!.dataset[
    "unitId"
  ]!;
  change(card(id).getByLabelText("Scanner model"), "drive");
  change(card(id).getByLabelText("Folder path"), f.folders.second);
  await connect(id);
  expect(card(id).getByRole("alert")).toHaveTextContent("another scanner");
  expect(f.bridge.saveLogin).not.toHaveBeenCalled();
  expect(f.bridge.testFolder).not.toHaveBeenCalled();
  expect(selected.row().getByLabelText("Password")).toHaveValue(secretSentinel);
});

it("stops after one busy retry and clears the stale failure on a successful manual save", async () => {
  const f = await start(),
    selected = networkEntry(f);
  const busy = new Error("Another settings transaction is active");
  const compare = vi.mocked(f.bridge.compareSettings!);
  compare.mockClear().mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
  await connect(selected.id);
  await waitFor(() => expect(qaWritesHeld()).toBe(false));
  expect(compare).toHaveBeenCalledTimes(2);
  expect(selected.row().getByRole("alert")).toHaveTextContent("Settings are busy");
  expect(f.bridge.saveLogin).not.toHaveBeenCalled();
  expect(f.bridge.testFolder).not.toHaveBeenCalled();
  await save();
  expect(selected.row().queryByRole("alert")).toBeNull();
  expect(f.qa.config.sources[0]?.path).toBe(f.folders.second);
});

it.each([
  ["Local / Desktop", "C:\\Synthetic"],
  ["Mapped Windows drive", "Z:\\Synthetic"],
  ["Network", "\\\\fixture.invalid\\qa"],
])(
  "detects a new %s scanner before Connect & Save and clears a stale suggestion",
  async (kind, path) => {
    const f = await start();
    const detect = vi
      .spyOn(await import("@/lib/qa-pdf"), "detectSetupModel")
      .mockResolvedValue("drive");
    f.bridge.pickPreview = vi.fn(async () => ({ id: "selection", path }));
    f.bridge.nextPreview = vi.fn(async () => ({
      files: [new Uint8Array([1])],
      total: 1,
      done: true,
    }));
    f.bridge.endPreview = vi.fn(async () => {});
    fireEvent.click(page().getByRole("button", { name: "Add scanner" }));
    const id = [...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!.dataset[
      "unitId"
    ]!;
    const row = card(id);
    fireEvent.click(row.getByRole("button", { name: kind }));
    const choose = () =>
      act(async () => {
        fireEvent.click(row.getByRole("button", { name: /^Choose existing folder/ }));
      });
    await choose();
    expect(row.getByLabelText("Scanner model")).toHaveValue("drive");
    expect(row.getByText(/Detected SOMATOM Drive from the folder/)).toBeVisible();
    expect(f.qa.config.units).toHaveLength(1);
    expect(f.bridge.saveLogin).not.toHaveBeenCalled();
    expect(f.bridge.testFolder).not.toHaveBeenCalled();
    change(row.getByLabelText("Folder path"), path + "2");
    expect(row.getByLabelText("Scanner model")).toHaveValue("");
    await choose();
    detect.mockRejectedValueOnce(Error("unreadable"));
    await choose();
    expect(row.getByLabelText("Scanner model")).toHaveValue("");
    expect(page().getByRole("alert")).toHaveTextContent("Choose the model manually");
    await choose();
    await connect(id);
    expect(f.qa.config.units.at(-1)?.model).toBe("drive");
    expect(f.bridge.testFolder).toHaveBeenCalledWith(
      expect.objectContaining({ unitId: id, scanner: "drive", path }),
    );
  },
);

it("stops an unfinished preview without assigning a model and respects a manual choice", async () => {
  const f = await start();
  const pick = vi.fn(async () => ({ id: "preview", path: f.folders.second }));
  f.bridge.pickPreview = pick;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.bridge.nextPreview = vi.fn(async () => {
    await pending;
    return { files: [new Uint8Array([1])], total: 1, done: true };
  });
  f.bridge.endPreview = vi.fn(async () => {
    finish();
  });
  const detect = vi
    .spyOn(await import("@/lib/qa-pdf"), "detectSetupModel")
    .mockResolvedValue("drive");
  fireEvent.click(page().getByRole("button", { name: "Add scanner" }));
  const id = [...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!.dataset[
    "unitId"
  ]!;
  const row = card(id);
  const choose = () =>
    fireEvent.click(row.getByRole("button", { name: /^Choose existing folder/ }));
  choose();
  await waitFor(() => expect(f.bridge.nextPreview).toHaveBeenCalled());
  fireEvent.click(page().getByRole("button", { name: "Stop model check" }));
  await waitFor(() => expect(page().getByRole("alert")).toHaveTextContent("stopped"));
  expect(row.getByLabelText("Scanner model")).toHaveValue("");
  expect(detect).not.toHaveBeenCalled();
  change(row.getByLabelText("Scanner model"), "edge");
  f.queue.push(f.folders.extra);
  await act(async () => {
    choose();
  });
  expect(row.getByLabelText("Scanner model")).toHaveValue("edge");
  expect(row.getByLabelText("Folder path")).toHaveValue(f.folders.extra);
  expect(pick).toHaveBeenCalledTimes(1);
});
