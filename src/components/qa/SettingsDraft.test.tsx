import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { StrictMode } from "react";
import { DEFAULT, normalizeConfig, type UnitConfig } from "@/lib/qa-settings";
import { settingsBaseToken } from "@/lib/qa-setup";
import { newUnit, newSource } from "@/lib/qa-identity";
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
  useConnection: () => ({ state: "idle", opened: [], checks: {} }),
  LiveLogView: () => null,
}));
vi.mock("@/components/qa/DriveBackup", () => ({ DriveBackup: () => null }));
vi.mock("sonner", () => ({ toast: { error: state.error, success: state.success } }));
import { Route } from "@/routes/settings";
const Component = (Route as unknown as { component: ComponentType }).component;
beforeEach(() => {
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
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const tab = (name: string) => {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
  fireEvent.click(screen.getByRole("tab", { name }));
};
it("retains rename and schedule when adding and linking until a single global Save", async () => {
  render(<Component />);
  change("Scanner display name", "Pending rename");
  tab("Schedule");
  change("Monthly due day", "19");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Synthetic second");
  change("Scanner folder", "/synthetic/second");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
  expect(state.save).not.toHaveBeenCalled();
  const names = screen.getAllByLabelText("Scanner display name");
  expect(names.map((input) => (input as HTMLInputElement).value)).toEqual([
    "Pending rename",
    "Synthetic second",
  ]);
  const pendingUnit = (document.querySelectorAll("[data-unit-id]")[1] as HTMLElement).dataset[
    "unitId"
  ]!;
  change("Link folder to scanner", pendingUnit);
  change("Additional folder path", "/synthetic/extra");
  fireEvent.click(screen.getByRole("button", { name: "Link folder" }));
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
  change("Scanner display name", "Keep pending name");
  state.config = normalizeConfig({
    ...state.config!,
    dueDay: 21,
    units: state.config!.units.map((u) => ({ ...u, name: "External name" })),
  });
  h.rerender(<Component />);
  expect(screen.getByLabelText("Scanner display name")).toHaveValue("Keep pending name");
  expect(screen.getByRole("alert")).toHaveTextContent("Settings changed elsewhere");
});
it("Setup Save does not save a password, approve a login or request reconnection", async () => {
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
    change("Password", "SYNTHETIC PASSWORD ONLY");
    change("Scanner display name", "Pending name");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
    expect(saveLogin).not.toHaveBeenCalled();
    expect(approveLegacyLogin).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  } finally {
    window.removeEventListener("ctqa:reconnect", listener);
  }
});
it("cancels the entire pending draft without a settings or credential write", async () => {
  render(<Component />);
  change("Scanner display name", "Discard this rename");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Discard unit");
  change("Scanner folder", "/synthetic/discard");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
  expect(screen.getAllByLabelText("Scanner display name")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Cancel pending changes" }));
  expect(screen.getAllByLabelText("Scanner display name")).toHaveLength(1);
  expect(screen.getByLabelText("Scanner display name")).toHaveValue("Synthetic original");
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
  change("Scanner folder", "/synthetic/pending");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
  const ids = () =>
    Array.from(document.querySelectorAll("[data-unit-id]")).map(
      (node) => (node as HTMLElement).dataset["unitId"],
    );
  const before = ids();
  expect(allocate).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getAllByLabelText("Scanner display name")[0]!, { target: { value: "" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(state.save).not.toHaveBeenCalled();
  expect(screen.getAllByLabelText("Scanner display name")[0]).toHaveValue("");
  expect(ids()).toEqual(before);
  fireEvent.change(screen.getAllByLabelText("Scanner display name")[0]!, {
    target: { value: "Still pending" },
  });
  state.save.mockRejectedValueOnce(Error("SYNTHETIC persistence denied"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ })));
  expect(screen.getAllByLabelText("Scanner display name")[0]).toHaveValue("Still pending");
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
it("rejects invalid Add without allocating IDs and retains the form", () => {
  render(<Component />);
  const allocate = vi.spyOn(crypto, "randomUUID");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", " ");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
  expect(screen.getByLabelText("Scanner name")).toHaveValue(" ");
  expect(allocate).not.toHaveBeenCalled();
  expect(state.save).not.toHaveBeenCalled();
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
  change("Scanner display name", "One save only");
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
  expect(screen.getByLabelText("Scanner display name")).toHaveValue("Clean external");
  change("Scanner display name", "Dirty local");
  state.config = normalizeConfig({
    ...state.config!,
    dueDay: 23,
    units: state.config!.units.map((unit) => ({ ...unit, name: "Newer external" })),
  });
  h.rerender(<Component />);
  expect(screen.getByLabelText("Scanner display name")).toHaveValue("Dirty local");
  expect(screen.getByRole("button", { name: /^Save$/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel pending changes" }));
  expect(screen.getByLabelText("Scanner display name")).toHaveValue("Newer external");
  tab("Schedule");
  expect(screen.getByLabelText("Monthly due day")).toHaveValue(23);
  expect(state.save).not.toHaveBeenCalled();
});
