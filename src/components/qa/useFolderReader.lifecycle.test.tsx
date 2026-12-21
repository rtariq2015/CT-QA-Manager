import type { UnitConfig } from "@/lib/qa-settings";
import type { FolderStart } from "@/lib/qa-desktop";
import { renderHook, act, cleanup } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { newUnit, newSource } from "@/lib/qa-identity";
import { normalizeConfig, DEFAULT, SETTINGS_KEY } from "@/lib/qa-settings";
import { getLog } from "@/lib/qa-logger";
import { getScanHistory } from "@/lib/qa-scan-log";
import { useFolderReader } from "./useFolderReader";
const state = vi.hoisted(() => ({ config: null as UnitConfig | null }));
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({
    config: state.config,
    settingsReady: true,
    catalogReadyForScan: true,
    classifyReport: vi.fn(),
    addReport: vi.fn(),
    addFailedImport: vi.fn(),
    latestReports: () => [],
    storedReport: () => undefined,
    refreshStoredFailures: async () => {},
    keepSourceIssues: vi.fn(),
  }),
}));
afterEach(() => {
  cleanup();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  localStorage.clear();
});
it("closes a successful native lease returned after renderer settings changed", async () => {
  const unit = newUnit("Synthetic", "xcite");
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [newSource(unit, "/synthetic/a")],
    assignments: {},
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.config));
  let finish!: (r: FolderStart) => void;
  const pending = new Promise<FolderStart>((r) => (finish = r));
  const endFolderScan = vi.fn(async () => {});
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
    startFolderScan: vi.fn(() => pending),
    endFolderScan,
  };
  const { result } = renderHook(() => useFolderReader());
  let scan!: Promise<void>;
  act(() => {
    scan = result.current.connectAll();
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...state.config, sync: "60" }));
  await act(async () => {
    finish({ ok: true, id: "synthetic-stale-lease", total: 0 });
    await scan;
  });
  expect(endFolderScan).toHaveBeenCalledExactlyOnceWith("synthetic-stale-lease");
});
it("reports an unconfirmed scanner once instead of once per PDF", async () => {
  const unit = { ...newUnit("Synthetic", "xcite"), provisional: true };
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [newSource(unit, "/synthetic/a")],
    assignments: {},
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.config));
  const endFolderScan = vi.fn(async () => {}),
    nextFolderBatch = vi.fn();
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
    startFolderScan: async () => ({ ok: true, id: "synthetic-lease", total: 1478 }),
    nextFolderBatch,
    endFolderScan,
  };
  const { result } = renderHook(() => useFolderReader());
  await act(async () => result.current.connectAll());
  expect(nextFolderBatch).not.toHaveBeenCalled();
  expect(endFolderScan).toHaveBeenCalledExactlyOnceWith("synthetic-lease");
  expect(getScanHistory().at(-1)?.sourceError?.code).toBe("scanner-unconfirmed");
  expect(getLog().at(-1)?.message).toMatch(/Confirm the model of Synthetic in Settings/);
});

it("automatically retries only offline folders and resets after recovery without scanning disabled folders", async () => {
  vi.useFakeTimers();
  const unit = newUnit("Synthetic", "xcite");
  const offline = newSource(unit, "/synthetic/offline"),
    healthy = newSource(unit, "/synthetic/healthy"),
    disabled = { ...newSource(unit, "/synthetic/disabled"), enabled: false };
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [offline, healthy, disabled],
    assignments: {},
    sync: "launch",
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.config));
  let recovered = false;
  const start = vi.fn(async (source) =>
    source.id === offline.id && !recovered
      ? { ok: false, error: "Synthetic offline", diagnostic: { code: "folder-unavailable" } }
      : { ok: true, id: source.id, total: 0 },
  );
  Object.assign(window, {
    ctqaDesktop: {
      startFolderScan: start,
      endFolderScan: vi.fn(),
      nextFolderBatch: async () => ({ files: [], unreadableFiles: [], unchanged: 0, done: true }),
    },
  });
  const hook = renderHook(() => useFolderReader());
  try {
    await act(async () => hook.result.current.connectAll());
    expect(start.mock.calls.map(([s]) => s.id)).toEqual([offline.id, healthy.id]);
    start.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(start.mock.calls.map(([s]) => s.id)).toEqual([offline.id]);
    recovered = true;
    start.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(start.mock.calls.map(([s]) => s.id)).toEqual([offline.id]);
    start.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(start).not.toHaveBeenCalled();
    recovered = false;
    await act(async () => hook.result.current.connectAll());
    start.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(start.mock.calls.map(([s]) => s.id)).toEqual([offline.id]);
  } finally {
    hook.unmount();
    vi.useRealTimers();
  }
});
