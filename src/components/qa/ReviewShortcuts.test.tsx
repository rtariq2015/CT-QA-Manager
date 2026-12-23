import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState, type ComponentType, type ReactNode } from "react";
import { AppShell } from "./AppShell";
import { QaProvider, useQa } from "@/lib/qa-store";
import { DEFAULT, normalizeConfig, SETTINGS_KEY, type UnitConfig } from "@/lib/qa-settings";
import { newUnit } from "@/lib/qa-identity";
import { parseSiemensPages } from "@/lib/qa-parser";
import { REPORT_PARSER_REVISION } from "@/lib/qa-parser-upgrade";
import { pauseImports } from "@/lib/qa-import-gate";
import { _reset } from "@/lib/qa-logger";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { setupDesktop } from "@/test/setup-desktop";
const route = vi.hoisted(() => ({
  search: {} as { month?: string; unit?: string; lane?: "exceptions" | "filing" | "failed" },
  listeners: new Set<() => void>(),
  outlet: null as ComponentType | null,
}));
const notices = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: notices }));
vi.mock("@tanstack/react-router", async () => {
  const React = await import("react");
  return {
    createFileRoute: () => (options: { component: ComponentType }) => ({
      ...options,
      useSearch: () =>
        React.useSyncExternalStore(
          (notify) => {
            route.listeners.add(notify);
            return () => route.listeners.delete(notify);
          },
          () => route.search,
        ),
      useNavigate:
        () =>
        async (options: {
          search: ((current: typeof route.search) => typeof route.search) | typeof route.search;
        }) => {
          route.search =
            typeof options.search === "function" ? options.search(route.search) : options.search;
          for (const notify of route.listeners) notify();
        },
    }),
    Outlet: () => (route.outlet ? React.createElement(route.outlet) : null),
    Link: ({
      children,
      to,
      className,
      onClick,
    }: {
      children: ReactNode;
      to?: string;
      className?: string;
      onClick?: () => void;
    }) => (
      <a href={to} className={className} onClick={onClick}>
        {children}
      </a>
    ),
  };
});
import { Route } from "@/routes/review";
const Review = (Route as unknown as { component: ComponentType }).component;
const legacyFilings = '{"r42":"Monthly","__proto__":"Other"}';
const fixtures: Awaited<ReturnType<typeof setupDesktop>>[] = [],
  releaseGates: (() => void)[] = [];
afterEach(async () => {
  await act(async () => {
    for (const release of releaseGates.splice(0)) release();
  });
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  pauseImports();
  _reset();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  for (const f of fixtures.splice(0)) f.dispose();
  route.search = {};
  route.listeners.clear();
  notices.success.mockClear();
  notices.error.mockClear();
  notices.warning.mockClear();
});
function reports(config: UnitConfig, clean = false) {
  const unit = config.units[0]!;
  return ["legacy-a", "legacy-b"].map((id, index) => ({
    ...parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM Drive",
            "Software Version syngo CT VB30A",
            `2026-12-15 07:05:${index ? "15" : "14"}`,
          ],
        },
        {
          page: 2,
          lines: [
            "1. Quality IEC Constancy Noise OK....3",
            ...(clean ? [] : ["2. Quality IEC Constancy Homogeneity NOT OK....4"]),
          ],
        },
        {
          page: 3,
          lines: [
            "1. Quality IEC Constancy Noise",
            "Test: Body mode",
            "Voltage 120 kV",
            "Results for System A",
            "Slice 1 3.8 HU",
            "Tolerance 2.5 ... 4.4 HU",
          ],
        },
      ],
      `${id}.pdf`,
      1,
    ),
    id,
    originalUrl: "about:blank",
    parserRevision: REPORT_PARSER_REVISION,
    identity: {
      state: "assigned" as const,
      unitId: unit.id,
      archiveRoot: unit.archiveRoot,
      printed: [],
    },
  }));
}
async function mount(options: { clean?: boolean; busy?: boolean } = {}) {
  route.search = {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const unit = newUnit("Synthetic Drive", "drive"),
    config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 3,
      units: [unit],
      sources: [],
      identifierMappings: [],
      assignments: {},
    }),
    raw = reports(config, options.clean);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  localStorage.setItem("qa-filings", legacyFilings);
  let release = () => {};
  if (options.busy) {
    const f = await setupDesktop(() => config);
    fixtures.push(f);
    f.bridge.listCatalog = async () => raw.map((r) => ({ ...r, parserRevision: 0 }));
    Object.assign(window, { ctqaDesktop: f.bridge });
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve({ ok: false } as Response);
    });
    releaseGates.push(release);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending),
    );
  }
  route.outlet = Review;
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    const [popup, setPopup] = useState(false);
    return (
      <>
        <button aria-label="Outside Review">Outside</button>
        <Popover open={popup} modal={false}>
          <PopoverTrigger asChild>
            <button onClick={() => setPopup(true)}>Nonmodal options</button>
          </PopoverTrigger>
          <PopoverContent onOpenAutoFocus={(e) => e.preventDefault()}>
            <button>Popup action</button>
          </PopoverContent>
        </Popover>
      </>
    );
  }
  render(
    <QaProvider>
      <AppShell />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.settingsReady).toBe(true));
  if (!options.busy) {
    await waitFor(() => expect(qa.catalogReadyForScan).toBe(true));
    act(() => {
      for (const r of raw) qa.addReport(r);
    });
  } else await waitFor(() => expect(qa.filingBusy).toBe(true));
  await screen.findByRole("region", { name: "Review keyboard area" });
  return {
    get qa() {
      return qa;
    },
    raw,
    release,
  };
}
const region = () => screen.getByRole<HTMLElement>("region", { name: "Review keyboard area" });
const current = () => screen.getByLabelText<HTMLSelectElement>("Select queued report").value;
async function key(
  target: Element,
  value: string,
  init: KeyboardEventInit = {},
  prevented = false,
) {
  const event = new KeyboardEvent("keydown", {
    key: value,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  if (prevented) event.preventDefault();
  const prevent = vi.spyOn(event, "preventDefault");
  await act(async () => {
    target.dispatchEvent(event);
  });
  return { event, prevent };
}
const focus = (element: HTMLElement) => act(() => element.focus());
function snapshot(qa: ReturnType<typeof useQa>) {
  return {
    filings: localStorage.getItem("qa-filings"),
    overrides: structuredClone(qa.overrides),
    history: structuredClone(qa.history),
    current: current(),
  };
}
function unchanged(qa: ReturnType<typeof useQa>, before: ReturnType<typeof snapshot>) {
  expect(localStorage.getItem("qa-filings")).toBe(before.filings);
  expect(qa.overrides).toEqual(before.overrides);
  expect(qa.history).toEqual(before.history);
  expect(current()).toBe(before.current);
}
it.each(["d", "m", "o"])(
  "focused visible Review %s files once after persistence and Z restores raw report/identity/printed values",
  async (letter) => {
    const h = await mount(),
      area = region(),
      id = current(),
      original = h.qa.reports.find((r) => r.id === id)!;
    focus(area);
    const first = await key(area, letter);
    expect(first.event.defaultPrevented).toBe(true);
    expect(h.qa.history).toHaveLength(1);
    expect(h.qa.history[0]?.id).toBe(id);
    expect(h.qa.overrides[id]).toBe(
      ({ d: "Daily", m: "Monthly", o: "Other" } as const)[letter as "d" | "m" | "o"],
    );
    expect(JSON.parse(localStorage.getItem("qa-filings")!)[id]).toBe(h.qa.overrides[id]);
    expect(notices.success).toHaveBeenCalledTimes(1);
    expect(current()).not.toBe(id);
    const filed = h.qa.reports.find((r) => r.id === id)!;
    expect(filed.printedStatus).toBe("NOT OK");
    expect(filed.measurements).toEqual(original.measurements);
    expect(filed.identity).toEqual(original.identity);
    expect(filed.measurements).toHaveLength(1);
    expect(filed.measurements[0]).toMatchObject({
      value: 3.8,
      lower: 2.5,
      upper: 4.4,
      kv: 120,
      tube: "A",
    });
    focus(region());
    expect((await key(region(), "z")).event.defaultPrevented).toBe(true);
    expect(current()).toBe(id);
    expect(h.qa.history).toEqual([]);
    expect(localStorage.getItem("qa-filings")).toBe(legacyFilings);
    expect(h.qa.reports.map((r) => r.id).sort()).toEqual(h.raw.map((r) => r.id).sort());
  },
);
it("J/K navigate only the focused Review; unrelated keys and outside focus remain untouched", async () => {
  const h = await mount(),
    area = region(),
    first = current();
  const shortcuts = screen.getByText("Keyboard shortcuts for Review");
  expect(shortcuts.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(shortcuts);
  fireEvent.click(screen.getByRole("button", { name: "Use keyboard shortcuts" }));
  expect(area).toHaveFocus();
  expect((await key(area, "j")).event.defaultPrevented).toBe(true);
  expect(current()).not.toBe(first);
  expect((await key(area, "k")).event.defaultPrevented).toBe(true);
  expect(current()).toBe(first);
  for (const value of ["Tab", "Escape", "Enter", " ", "x"]) {
    const event = await key(area, value);
    expect(event.prevent).not.toHaveBeenCalled();
  }
  const before = snapshot(h.qa),
    outside = screen.getByRole<HTMLElement>("button", { name: "Outside Review" });
  focus(outside);
  expect((await key(area, "d")).prevent).not.toHaveBeenCalled();
  await key(outside, "j");
  unchanged(h.qa, before);
});
it("consumed/repeated/composing/modifier events and hidden/inert/aria-hidden ancestry never file or advance", async () => {
  const h = await mount(),
    area = region(),
    before = snapshot(h.qa);
  focus(area);
  for (const init of [
    { repeat: true },
    { isComposing: true },
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { shiftKey: true },
  ])
    expect((await key(area, "d", init)).prevent).not.toHaveBeenCalled();
  expect((await key(area, "m", {}, true)).prevent).not.toHaveBeenCalled();
  unchanged(h.qa, before);
  for (const [name, value] of [
    ["hidden", ""],
    ["inert", ""],
    ["aria-hidden", "true"],
  ] as const) {
    area.parentElement!.setAttribute(name, value);
    focus(area);
    expect((await key(area, "o")).prevent).not.toHaveBeenCalled();
    area.parentElement!.removeAttribute(name);
    unchanged(h.qa, before);
  }
  area.style.display = "none";
  focus(area);
  expect((await key(area, "d")).prevent).not.toHaveBeenCalled();
  area.style.display = "";
  area.style.visibility = "hidden";
  expect((await key(area, "j")).prevent).not.toHaveBeenCalled();
  area.style.visibility = "";
  unchanged(h.qa, before);
});
it("native/nested editable/widget targets retain their keys without wrong preventDefault", async () => {
  const h = await mount(),
    area = region(),
    before = snapshot(h.qa);
  for (const tag of ["input", "select", "textarea", "button"]) {
    const element = document.createElement(tag);
    area.append(element);
    focus(element);
    expect((await key(element, "d")).prevent).not.toHaveBeenCalled();
    element.remove();
  }
  for (const kind of ["contenteditable", "textbox", "combobox", "listbox", "slider"]) {
    const parent = document.createElement("div"),
      child = document.createElement("span");
    parent.tabIndex = 0;
    if (kind === "contenteditable") parent.setAttribute(kind, "true");
    else parent.setAttribute("role", kind);
    parent.append(child);
    area.append(parent);
    focus(parent);
    expect((await key(child, "m")).prevent).not.toHaveBeenCalled();
    parent.remove();
  }
  unchanged(h.qa, before);
});
it.each(["Keyboard shortcuts", "Live activity log"])(
  "real shell %s portal blocks filing/undo/navigation until Review deliberately regains focus",
  async (name) => {
    const h = await mount();
    focus(region());
    await key(region(), "d");
    const before = snapshot(h.qa);
    const trigger = screen.getByRole<HTMLElement>("button", { name });
    focus(trigger);
    fireEvent.click(trigger);
    const overlay = await screen.findByRole("dialog", { name });
    const close = within(overlay).getByRole<HTMLButtonElement>("button", { name: "Close" });
    focus(close);
    for (const value of ["d", "m", "o", "z", "j", "k"]) await key(close, value);
    unchanged(h.qa, before);
    expect(notices.success).toHaveBeenCalledTimes(1);
    // DOM hideOthers, not merely React portal ancestry, excludes background Review.
    expect(
      document
        .querySelector('[aria-label="Review keyboard area"]')
        ?.closest('[aria-hidden="true"]'),
    ).not.toBeNull();
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole("dialog", { name })).toBeNull());
    const area = region();
    await key(area, "z");
    unchanged(h.qa, before); // restored focus is shell trigger, not Review
    focus(area);
    await key(area, "z");
    expect(h.qa.history).toEqual([]);
    expect(localStorage.getItem("qa-filings")).toBe(legacyFilings);
  },
);
it("nonmodal popup focus blocks Review but popup presence alone does not block focused Review", async () => {
  const h = await mount(),
    before = snapshot(h.qa);
  fireEvent.click(screen.getByRole("button", { name: "Nonmodal options" }));
  const popup = await screen.findByRole<HTMLElement>("button", { name: "Popup action" });
  focus(popup);
  await key(popup, "d");
  await key(popup, "j");
  unchanged(h.qa, before);
  focus(region());
  expect(popup).toBeInTheDocument();
  await key(region(), "o");
  expect(h.qa.history).toHaveLength(1);
});
it("inline PDF display alone permits focused Review, but iframe focus/target never files", async () => {
  const h = await mount(),
    before = snapshot(h.qa);
  fireEvent.click(screen.getByRole("button", { name: "View PDF" }));
  const frame = screen.getByTitle<HTMLIFrameElement>(`PDF ${current()}.pdf`);
  focus(frame);
  await key(frame, "d");
  await key(region(), "m");
  unchanged(h.qa, before);
  focus(region());
  expect(frame).toBeInTheDocument();
  await key(region(), "d");
  expect(h.qa.history).toHaveLength(1);
  expect(h.qa.reports.find((r) => r.id === before.current)?.printedStatus).toBe("NOT OK");
});
it("real dropdown and matching confirmation keep widget control; explicit menu and group confirmation still commit", async () => {
  const h = await mount({ clean: true }),
    before = snapshot(h.qa);
  const menu = screen.getByRole<HTMLElement>("button", { name: /^File as/ });
  focus(menu);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  const item = await screen.findByRole<HTMLElement>("menuitem", { name: /Monthly/ });
  focus(item);
  await key(item, "d");
  unchanged(h.qa, before);
  fireEvent.click(item);
  await waitFor(() => expect(h.qa.history).toHaveLength(1));
  expect(h.qa.overrides[before.current]).toBe("Monthly");
  focus(region());
  await key(region(), "z");
  expect(h.qa.pending).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Review 2 matching reports" }));
  const dialog = await screen.findByRole("dialog", { name: "File 2 matching reports" });
  const cancel = within(dialog).getByRole<HTMLElement>("button", { name: "Cancel" });
  focus(cancel);
  const beforeGroup = snapshot(h.qa);
  for (const value of ["d", "m", "o", "z", "j", "k"]) await key(cancel, value);
  unchanged(h.qa, beforeGroup);
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "Other" } });
  await act(async () =>
    within(dialog).getByRole<HTMLButtonElement>("button", { name: "File 2 reports" }).click(),
  );
  expect(h.qa.pending).toHaveLength(0);
  expect(h.qa.history).toHaveLength(2);
  expect(h.qa.reports.every((r) => r.type === "Other")).toBe(true);
  await act(async () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Undo last group" }).click(),
  );
  expect(h.qa.pending).toHaveLength(2);
  expect(localStorage.getItem("qa-filings")).toBe(legacyFilings);
});
it.each(["file", "undo"])(
  "actual %s persistence refusal preserves selection/map/history/printed evidence without success",
  async (action) => {
    const h = await mount();
    if (action === "undo") {
      focus(region());
      await key(region(), "d");
    }
    const before = snapshot(h.qa),
      raw = structuredClone(h.qa.reports),
      successes = notices.success.mock.calls.length,
      original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
      if (k === "qa-filings")
        throw new DOMException("Synthetic quota refusal", "QuotaExceededError");
      original.call(this, k, v);
    });
    focus(region());
    await key(region(), action === "file" ? "d" : "z");
    unchanged(h.qa, before);
    expect(h.qa.reports).toEqual(raw);
    expect(notices.success.mock.calls).toHaveLength(successes);
  },
);
it("failed lane and actual provider archive-busy phase ignore shortcut input", async () => {
  const h = await mount();
  act(() =>
    h.qa.addFailedImport({
      id: "synthetic-failure",
      fileName: "failed.pdf",
      code: "invalid-pdf",
      archived: false,
      at: "2026-12-15T07:00:00.000Z",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Import issues (1)" }));
  const area = region();
  focus(area);
  const before = {
    map: localStorage.getItem("qa-filings"),
    history: structuredClone(h.qa.history),
  };
  for (const value of ["d", "m", "o", "z", "j", "k"])
    expect((await key(area, value)).prevent).not.toHaveBeenCalled();
  expect(localStorage.getItem("qa-filings")).toBe(before.map);
  expect(h.qa.history).toEqual(before.history);
  cleanup();
  localStorage.clear();
  pauseImports();
  const busy = await mount({ busy: true });
  try {
    const busyBefore = snapshot(busy.qa);
    focus(region());
    for (const value of ["d", "z", "j"])
      expect((await key(region(), value)).prevent).not.toHaveBeenCalled();
    unchanged(busy.qa, busyBefore);
  } finally {
    await act(async () => busy.release());
    await waitFor(() => expect(busy.qa.filingBusy).toBe(false));
  }
});

it("shows month-specific counts and can return to the complete queue in one click", async () => {
  const { qa } = await mount();
  expect(qa.pending).toHaveLength(2);
  act(() => {
    route.search = { month: "2025-02", unit: qa.config.units[0]!.id, lane: "exceptions" };
    for (const notify of route.listeners) notify();
  });
  expect(screen.getByRole("button", { name: "QA exceptions (0)" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show all waiting items (2)" }));
  expect(route.search).toEqual({});
  expect(screen.getByRole("button", { name: "QA exceptions (2)" })).toBeVisible();
  expect(qa.pending).toHaveLength(2);
});
it("searches retained decisions and identifies new acknowledgments", async () => {
  const h = await mount();
  const id = current();
  await act(async () => {
    await h.qa.file(id, "Daily", true);
  });
  fireEvent.click(screen.getByText("Filing and acknowledgment history"));
  const input = await screen.findByLabelText("Search filing history");
  fireEvent.change(input, { target: { value: "no such report" } });
  expect(screen.getByText("0 matching entries")).toBeVisible();
  fireEvent.change(input, { target: { value: id } });
  expect(screen.getByText("Filed as Daily")).toBeVisible();
  fireEvent.change(input, { target: { value: "acknowledged" } });
  fireEvent.click(screen.getByRole("button", { name: "Recent actions" }));
  expect(screen.getByText(/acknowledged as Daily/)).toBeVisible();
});

it("keeps a follow-up note with just its reviewed report and removes it on undo", async () => {
  const h = await mount(),
    id = current();
  fireEvent.click(screen.getByText("Add a review note"));
  const field = screen.getByLabelText("Review note (optional)");
  focus(field);
  await key(field, "d");
  expect(h.qa.history).toHaveLength(0);
  fireEvent.change(field, { target: { value: "Synthetic follow-up" } });
  focus(region());
  await key(region(), "d");
  expect(h.qa.history[0]).toMatchObject({ id, note: "Synthetic follow-up" });
  expect(localStorage.getItem("qa-filing-history-v1")).toContain("Synthetic follow-up");
  expect(screen.getByLabelText("Review note (optional)")).toHaveValue("");
  focus(region());
  await key(region(), "z");
  expect(h.qa.history).toHaveLength(0);
  expect(h.qa.reports.find((r) => r.id === id)?.printedStatus).toBe("NOT OK");
});
