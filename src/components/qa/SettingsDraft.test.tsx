import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { StrictMode } from "react";
import { DEFAULT, normalizeConfig, type UnitConfig } from "@/lib/qa-settings";
import { settingsBaseToken } from "@/lib/qa-setup";
import { newUnit, newSource } from "@/lib/qa-identity";
import { _reset, getConnection, markFolderOpened, recordFolderCheck } from "@/lib/qa-logger";
const state = vi.hoisted(() => ({
  config: null as UnitConfig | null,
  save: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType }) => options,
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({
    config: state.config,
    settingsReady: true,
    reports: [],
    pending: [],
    failedImports: [],
    overrides: {},
    theme: "light",
    compact: false,
    saveConfig: state.save,
  }),
}));
vi.mock("@/components/qa/LiveLog", () => ({
  useConnection: () => getConnection(),
  LiveLogView: () => null,
}));
vi.mock("@/components/qa/DriveBackup", () => ({ DriveBackup: () => null }));
vi.mock("sonner", () => ({
  toast: { error: state.error, success: state.success, warning: vi.fn() },
}));
import { Route } from "@/routes/settings";
const Component = (Route as unknown as { component: ComponentType }).component;
beforeEach(() => {
  _reset();
  localStorage.clear();
  const unit = newUnit("Synthetic original", "xcite"),
    source = newSource(unit, "/synthetic/intake", "network");
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [source],
    assignments: {},
  });
  state.save.mockImplementation(async (next: UnitConfig) => next);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  localStorage.clear();
});
const change = (label: string, value: string) =>
  fireEvent.change(screen.getAllByLabelText(label).at(-1)!, { target: { value } });
const tab = (name: string) => {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
  fireEvent.click(screen.getByRole("tab", { name }));
};
it("retains rename and schedule when adding and linking until a single global Save", async () => {
  render(<Component />);
  change("Scanner name", "Pending rename");
  tab("General");
  change("Monthly due day", "19");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Synthetic second");
  change("Scanner model", "xcite");
  change("Folder path", "/synthetic/second");
  expect(state.save).not.toHaveBeenCalled();
  const names = screen.getAllByLabelText("Scanner name");
  expect(names.map((input) => (input as HTMLInputElement).value)).toEqual([
    "Pending rename",
    "Synthetic second",
  ]);
  const pendingUnit = (document.querySelectorAll("[data-unit-id]")[1] as HTMLElement).dataset[
    "unitId"
  ]!;
  const card = document.querySelector<HTMLElement>(`section[data-unit-id="${pendingUnit}"]`)!;
  fireEvent.click(within(card).getByRole("button", { name: /Add Folder/ }));
  change("Folder path", "/synthetic/extra");
  expect(state.save).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(state.save).toHaveBeenCalledTimes(1);
  expect(state.save.mock.calls[0]?.[0]).toMatchObject({
    dueDay: 19,
    units: [{ name: "Pending rename" }, { id: pendingUnit, name: "Synthetic second" }],
    sources: [
      { path: "/synthetic/intake" },
      { unitId: pendingUnit, path: "/synthetic/second" },
      { unitId: pendingUnit, path: "/synthetic/extra" },
    ],
  });
});
it("does not clobber dirty settings on external config refresh", () => {
  const h = render(<Component />);
  change("Scanner name", "Keep pending name");
  state.config = normalizeConfig({
    ...state.config!,
    dueDay: 21,
    units: state.config!.units.map((u) => ({ ...u, name: "External name" })),
  });
  h.rerender(<Component />);
  expect(screen.getByLabelText("Scanner name")).toHaveValue("Keep pending name");
  expect(screen.getByRole("alert")).toHaveTextContent("Settings changed elsewhere");
});
it("keeps Retry available with the Windows error after a formerly opened drive fails", async () => {
  const source = state.config!.sources[0]!;
  source.path = "J:\\Reports";
  Object.assign(window, { ctqaDesktop: { loginStatus: async () => "none" } });
  markFolderOpened("Reports", "network", 5, source);
  recordFolderCheck(source, true);
  recordFolderCheck(source, false, { code: "network-login-failed", nativeCode: 86 });
  render(<Component />);
  expect(await screen.findByRole("button", { name: "Retry folder and scan" })).toBeEnabled();
  expect(screen.getByText(/Windows error 86/)).toBeVisible();
});
it("offers a mapped share as a draft and never saves it without a choice", async () => {
  const source = state.config!.sources[0]!;
  source.path = "J:\\Reports";
  const path = "\\\\synthetic\\QA\\Reports";
  const mappedSharePath = vi.fn(async () => path);
  Object.assign(window, { ctqaDesktop: { loginStatus: async () => "none", mappedSharePath } });
  render(<Component />);
  fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
  fireEvent.click(screen.getByRole("button", { name: "Find shared path" }));
  const use = await screen.findByRole("button", { name: "Use shared path" });
  expect(screen.getByLabelText("Folder path")).toHaveValue(source.path);
  fireEvent.click(use);
  expect(screen.getByLabelText("Folder path")).toHaveValue(path);
  expect(screen.getByLabelText("Username")).toHaveValue("");
  expect(screen.getByLabelText("Password")).toHaveValue("");
  expect(source.path).toBe("J:\\Reports");
  expect(state.save).not.toHaveBeenCalled();
});
it("discards a delayed share proposal if the drive has changed", async () => {
  state.config!.sources[0]!.path = "J:\\Reports";
  let finish!: (path: string) => void;
  const mappedSharePath = () =>
    new Promise<string>((resolve) => {
      finish = resolve;
    });
  Object.assign(window, { ctqaDesktop: { loginStatus: async () => "none", mappedSharePath } });
  render(<Component />);
  fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
  fireEvent.click(screen.getByRole("button", { name: "Find shared path" }));
  change("Folder path", "K:\\Reports");
  await act(async () => finish("\\\\synthetic\\QA\\Reports"));
  expect(screen.queryByRole("button", { name: "Use shared path" })).toBeNull();
  expect(screen.getByLabelText("Folder path")).toHaveValue("K:\\Reports");
  expect(state.save).not.toHaveBeenCalled();
});
it("Setup Save does not save a password or approve a login, and reads the folders again", async () => {
  state.config!.sources[0]!.path = String.raw`\\synthetic\qa`;
  const saveLogin = vi.fn(),
    approveLegacyLogin = vi.fn(),
    events: string[] = [];
  Object.assign(window, {
    ctqaDesktop: { loginStatus: async () => "none", saveLogin, approveLegacyLogin },
  });
  const listener = () => events.push("reconnect");
  window.addEventListener("ctqa:reconnect", listener);
  try {
    render(<Component />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
    change("Password", "SYNTHETIC PASSWORD ONLY");
    change("Scanner name", "Pending name");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
    expect(saveLogin).not.toHaveBeenCalled();
    expect(approveLegacyLogin).not.toHaveBeenCalled();
    await waitFor(() => expect(events).toEqual(["reconnect"]));
  } finally {
    window.removeEventListener("ctqa:reconnect", listener);
  }
});
it("cancels the entire pending draft without a settings or credential write", async () => {
  render(<Component />);
  change("Scanner name", "Discard this rename");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Discard unit");
  change("Folder path", "/synthetic/discard");
  expect(screen.getAllByLabelText("Scanner name")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Cancel changes" }));
  expect(screen.getAllByLabelText("Scanner name")).toHaveLength(1);
  expect(screen.getByLabelText("Scanner name")).toHaveValue("Synthetic original");
  expect(screen.queryByText("Unsaved settings changes")).toBeNull();
  expect(state.save).not.toHaveBeenCalled();
});
it("keeps pending edits and allocated IDs across invalid input, failed save and explicit retry", async () => {
  render(
    <StrictMode>
      <Component />
    </StrictMode>,
  );
  const allocate = vi.spyOn(crypto, "randomUUID");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Pending unit");
  change("Scanner model", "xcite");
  change("Folder path", "/synthetic/pending");
  const ids = () =>
    Array.from(document.querySelectorAll("[data-unit-id]")).map(
      (node) => (node as HTMLElement).dataset["unitId"],
    );
  const before = ids();
  expect(allocate).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getAllByLabelText("Scanner name")[0]!, { target: { value: "" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(state.save).not.toHaveBeenCalled();
  expect(screen.getAllByLabelText("Scanner name")[0]).toHaveValue("");
  expect(ids()).toEqual(before);
  fireEvent.change(screen.getAllByLabelText("Scanner name")[0]!, {
    target: { value: "Still pending" },
  });
  state.save.mockRejectedValueOnce(Error("SYNTHETIC persistence denied"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(screen.getAllByLabelText("Scanner name")[0]).toHaveValue("Still pending");
  expect(ids()).toEqual(before);
  expect(state.success).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("SYNTHETIC persistence denied");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(state.save).toHaveBeenCalledTimes(2);
  expect(allocate).toHaveBeenCalledTimes(2);
  expect(ids()).toEqual(before);
  expect(state.save.mock.calls[0]?.[2]).toBe(settingsBaseToken(state.config!));
  expect(state.save.mock.calls[1]?.[2]).toBe(settingsBaseToken(state.config!));
  allocate.mockRestore();
});
it("allocates one draft card and refuses an empty name before persistence", async () => {
  render(<Component />);
  const allocate = vi.spyOn(crypto, "randomUUID");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", " ");
  change("Scanner model", "xcite");
  const ids = [...document.querySelectorAll("section[data-unit-id]")].map((node) =>
    node.getAttribute("data-unit-id"),
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(screen.getAllByLabelText("Scanner name").at(-1)).toHaveValue(" ");
  expect(allocate).toHaveBeenCalledTimes(2);
  expect(state.save).not.toHaveBeenCalled();
  expect(
    [...document.querySelectorAll("section[data-unit-id]")].map((node) =>
      node.getAttribute("data-unit-id"),
    ),
  ).toEqual(ids);
  allocate.mockRestore();
});
it("prevents a duplicate Save while the first persistence is pending", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.save.mockImplementation(async (next: UnitConfig) => {
    await gate;
    return next;
  });
  render(<Component />);
  change("Scanner name", "One save only");
  const save = screen.getByRole("button", { name: /^Save$/ });
  try {
    act(() => {
      save.click();
      save.click();
    });
    await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
  } finally {
    await act(async () => release());
  }
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
  expect(state.success).toHaveBeenCalledTimes(1);
});
it("refreshes a clean draft but keeps a dirty draft until Cancel loads the latest config", () => {
  const h = render(<Component />);
  state.config = normalizeConfig({
    ...state.config!,
    dueDay: 22,
    units: state.config!.units.map((unit) => ({ ...unit, name: "Clean external" })),
  });
  h.rerender(<Component />);
  expect(screen.getByLabelText("Scanner name")).toHaveValue("Clean external");
  change("Scanner name", "Dirty local");
  state.config = normalizeConfig({
    ...state.config!,
    dueDay: 23,
    units: state.config!.units.map((unit) => ({ ...unit, name: "Newer external" })),
  });
  h.rerender(<Component />);
  expect(screen.getByLabelText("Scanner name")).toHaveValue("Dirty local");
  expect(screen.getByRole("button", { name: /^Save$/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel changes" }));
  expect(screen.getByLabelText("Scanner name")).toHaveValue("Newer external");
  tab("General");
  expect(screen.getByLabelText("Monthly due day")).toHaveValue(23);
  expect(state.save).not.toHaveBeenCalled();
});

it("starts compact, shows every folder, and stages disable/enable without dropping history", async () => {
  state.config!.sources.push(newSource(state.config!.units[0]!, "Z:\\Synthetic", "network"));
  render(<Component />);
  expect(screen.getByRole("button", { name: "Edit Synthetic original" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getAllByRole("button", { name: "Edit folder" })).toHaveLength(2);
  expect(screen.getByRole("button", { name: /Add Folder/ })).toBeVisible();
  fireEvent.click(screen.getAllByRole("button", { name: "Edit folder" })[0]!);
  fireEvent.click(screen.getAllByRole("button", { name: "Disable folder" })[0]!);
  expect(state.save).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(state.save.mock.calls[0]![0].sources).toHaveLength(2);
  expect(state.save.mock.calls[0]![0].sources[0].enabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Enable folder" }));
  expect(screen.getAllByRole("button", { name: "Disable folder" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Enable folder" })).toBeNull();
});
it("mapped network folders offer Windows access without requesting UNC credentials", async () => {
  state.config!.sources[0]!.path = "Z:\\Synthetic";
  render(<Component />);
  fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(screen.getByRole("button", { name: "Mapped Windows drive" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

it("hides clean desktop save controls and infers new folder paths until type is explicitly chosen", async () => {
  Object.assign(window, {
    ctqaDesktop: {
      loginStatus: async () => "none",
      pickSetupFolder: async () => String.raw`\\synthetic\qa`,
    },
  });
  render(<Component />);
  await act(async () => {});
  expect(screen.queryByRole("button", { name: /^Save$/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel changes" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  expect(screen.getByRole("button", { name: /^Save$/ })).toBeVisible();
  const card = within([...document.querySelectorAll<HTMLElement>("section[data-unit-id]")].at(-1)!);
  expect(card.getByLabelText("Scanner name")).toBeVisible();
  fireEvent.change(card.getByLabelText("Folder path"), {
    target: { value: String.raw`\\synthetic\qa` },
  });
  expect(card.getByRole("button", { name: "Network" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.change(card.getByLabelText("Folder path"), { target: { value: String.raw`Z:\QA` } });
  expect(card.getByRole("button", { name: "Local / Desktop" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(card.getByRole("button", { name: "Network" }));
  fireEvent.change(card.getByLabelText("Folder path"), { target: { value: String.raw`C:\QA` } });
  expect(card.getByRole("button", { name: "Network" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(card.getByRole("button", { name: "Add Folder" }));
  const rows = [...document.querySelectorAll<HTMLElement>("[data-source-id]")];
  const folder = within(rows.at(-1)!);
  expect(folder.getByLabelText("Folder path")).toBeVisible();
  await act(async () =>
    fireEvent.click(folder.getByRole("button", { name: /^Choose existing folder/ })),
  );
  expect(folder.getByLabelText("Folder path")).toHaveValue(String.raw`\\synthetic\qa`);
  expect(folder.getByRole("button", { name: "Network" })).toHaveAttribute("aria-pressed", "true");
});

it("explicit Network exposes credentials on a Windows drive path before UNC entry and Mapped stays distinct", async () => {
  state.config!.sources[0]!.path = String.raw`C:\Users\Synthetic\AppData\Local\Temp\qa`;
  state.config!.sources[0]!.kind = "local";
  Object.assign(window, { ctqaDesktop: { loginStatus: async () => "none" } });
  render(<Component />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
  fireEvent.click(screen.getByRole("button", { name: "Network" }));
  expect(screen.getByLabelText("Password")).toBeVisible();
  change("Password", "SYNTHETIC-ONLY-SECRET");
  change("Username", "synthetic-account");
  expect(screen.getByRole("button", { name: "Network" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Mapped Windows drive" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  change("Folder path", String.raw`\\synthetic\qa`);
  expect(screen.getByLabelText("Password")).toHaveValue("SYNTHETIC-ONLY-SECRET");
  fireEvent.click(screen.getByRole("button", { name: "Mapped Windows drive" }));
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(screen.getByText(/No password is submitted/)).toBeVisible();
  const group = screen.getByRole("group", { name: /^Folder type for/ });
  expect(within(group).getAllByRole("button")).toHaveLength(3);
  expect(within(group).getByRole("button", { pressed: true })).toHaveTextContent(
    "Mapped Windows drive",
  );
  expect(screen.getByLabelText("Folder path")).toHaveAttribute("placeholder", String.raw`Z:\QA`);
  expect(screen.getByLabelText("Folder path")).toHaveAccessibleDescription(/File Explorer/);
  expect(screen.getByRole("button", { name: "Connect & Save" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Network" })).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(screen.getByRole("button", { name: "Network" }));
  expect(screen.getByLabelText("Username")).toHaveValue("synthetic-account");
  expect(screen.getByLabelText("Password")).toHaveValue("");
});

it("reopens a drive-letter network folder with its saved account visible until Mapped is explicitly chosen", async () => {
  state.config!.sources[0]!.path = String.raw`C:\Users\Synthetic\AppData\Local\Temp\qa`;
  state.config!.sources[0]!.user = "synthetic-user";
  Object.assign(window, { ctqaDesktop: { loginStatus: async () => "saved" } });
  render(<Component />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
  expect(screen.getByLabelText("Username")).toHaveValue("synthetic-user");
  expect(screen.getByLabelText("Password")).toBeVisible();
  expect(screen.getByRole("button", { name: "Network" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Mapped Windows drive" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  fireEvent.click(screen.getByRole("button", { name: "Mapped Windows drive" }));
  expect(screen.queryByLabelText("Username")).toBeNull();
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(screen.getByRole("button", { name: "Mapped Windows drive" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByText(/configured account is retained/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Network" }));
  expect(screen.getByLabelText("Username")).toHaveValue("synthetic-user");
  expect(state.save).not.toHaveBeenCalled();
});

it("requires a model and stages only the detected model on the new scanner and its folders", async () => {
  const pdf = await import("@/lib/qa-pdf");
  const detect = vi
    .spyOn(pdf, "detectSetupModel")
    .mockResolvedValueOnce("drive")
    .mockRejectedValueOnce(Error("ambiguous"));
  try {
    render(<Component />);
    fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
    const model = screen.getAllByLabelText("Scanner model").at(-1)!;
    expect(model).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(state.save).not.toHaveBeenCalled();
    const select = () =>
      fireEvent.change(screen.getByLabelText("Sample QA PDF"), {
        target: { files: [new File(["test"], "xcite.pdf")] },
      });
    await act(async () => {
      select();
    });
    expect(model).toHaveValue("drive");
    expect(screen.getByText(/Detected SOMATOM Drive/)).toBeVisible();
    expect(state.save).not.toHaveBeenCalled();
    await act(async () => {
      select();
    });
    expect(screen.getByText(/Could not confirm one printed/)).toBeVisible();
    expect(model).toHaveValue("drive");
    change("Folder path", "/synthetic/second");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(state.save.mock.calls[0]?.[0]).toMatchObject({
      units: [{ model: "xcite" }, { model: "drive" }],
      sources: [{ scanner: "xcite" }, { scanner: "drive" }],
      assignments: {},
      identifierMappings: [],
    });
  } finally {
    detect.mockRestore();
  }
});

it("keeps the account through portable Connect & Save and builds a UNC path from separate fields", async () => {
  const saveLogin = vi.fn(),
    testFolder = vi.fn(async () => ({ ok: true }));
  Object.assign(window, {
    ctqaPortableEnabled: true,
    ctqaDesktop: { loginStatus: async () => "none", saveLogin, testFolder },
  });
  try {
    render(<Component />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Network" }));
    change("Server name or IP address", "192.0.2.10");
    change("Shared folder and optional subfolder", "QA\\Daily");
    change("Username", "TEST\\fixture");
    change("Password", "synthetic-only");
    fireEvent.click(screen.getByLabelText("Remember password on this computer"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect & Save" }));
    });
    const source = state.save.mock.calls[0]?.[0].sources[0];
    expect(source).toMatchObject({ path: "\\\\192.0.2.10\\QA\\Daily", user: "TEST\\fixture" });
    expect(saveLogin).toHaveBeenCalledWith(source, "synthetic-only", true);
    expect(testFolder).toHaveBeenCalledWith(source);
  } finally {
    Reflect.deleteProperty(window, "ctqaPortableEnabled");
  }
});
it("picker clears pending password on share change", async () => {
  const saveLogin = vi.fn(),
    testFolder = vi.fn(async () => ({ ok: true }));
  const folder = "\\\\synthetic-b.invalid\\qa";
  Object.assign(window, {
    ctqaPortableEnabled: true,
    ctqaDesktop: {
      loginStatus: async () => "none",
      saveLogin,
      testFolder,
      pickSetupFolder: async () => folder,
    },
  });
  try {
    render(<Component />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Edit folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Network" }));
    change("Folder path", "\\\\synthetic-a.invalid\\qa");
    change("Username", "fixture");
    change("Password", "fixture-only");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Choose existing folder/ }));
    });
    expect(screen.getByLabelText("Folder path")).toHaveValue(folder);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect & Save" }));
    });
    expect(saveLogin).not.toHaveBeenCalled();
    expect(testFolder).toHaveBeenCalledWith(expect.objectContaining({ path: folder }));
  } finally {
    Reflect.deleteProperty(window, "ctqaPortableEnabled");
  }
});
it("rejects failed catalog writes even for first imports", async () => {
  const { saveArchivedReport } = await import("@/lib/qa-library");
  const seed = (await import("../../../tools/sqlite-phase4/synthetic-seed.json")).default;
  Object.assign(window, {
    ctqaDesktop: {
      saveCopy: async () => ({
        ok: true,
        existed: false,
        catalogError: "synthetic catalog write failure",
      }),
    },
  });
  const report = { ...seed.incoming.report, source: "uploaded", type: "Monthly" };
  const input = report as unknown as import("@/lib/qa-data").Report;
  await expect(
    saveArchivedReport(input, new Uint8Array([1]), input, undefined, false),
  ).rejects.toThrow("synthetic catalog");
});
