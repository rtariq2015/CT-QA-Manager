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
it("prepares saved Windows sessions before any folder probe and isolates a rejected account", async () => {
  const unit = newUnit("Synthetic", "drive");
  const mapped = newSource(unit, "J:\\QA", "network"),
    direct = { ...newSource(unit, "\\\\synthetic\\qa", "network"), user: "LAB\\fixture" },
    local = newSource(unit, "/synthetic/qa"),
    disabled = { ...newSource(unit, "K:\\QA", "network"), enabled: false };
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [local, mapped, direct, disabled],
    assignments: {},
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.config));
  const events: string[] = [];
  const prepareNetworkFolder = vi.fn(async (s: typeof mapped) => {
    events.push("prepare " + s.id);
    return s.id === mapped.id
      ? { ok: true, driveRestored: true }
      : {
          ok: false,
          error: "Synthetic",
          diagnostic: { code: "network-login-failed", nativeCode: 86 },
        };
  });
  const startFolderScan = vi.fn(async (s: typeof mapped) => {
    events.push("scan " + s.id);
    return { ok: true, id: s.id, total: 0 };
  });
  Object.assign(window, {
    ctqaDesktop: {
      prepareNetworkFolder,
      startFolderScan,
      endFolderScan: vi.fn(),
      nextFolderBatch: async () => ({ files: [], unreadableFiles: [], unchanged: 0, done: true }),
    },
  });
  await act(async () => {
    renderHook(() => useFolderReader(undefined, true));
  });
  expect(events).toEqual([
    "prepare " + direct.id,
    "prepare " + mapped.id,
    "scan " + local.id,
    "scan " + mapped.id,
  ]);
  expect(startFolderScan).toHaveBeenCalledWith(expect.objectContaining({ id: mapped.id }), false);
  expect(getScanHistory().at(-1)).toMatchObject({
    networkAccess: "shared-account",
    sourceError: { nativeCode: 86 },
  });
  expect(getScanHistory().at(-2)?.networkAccess).toBe("mapped");
  expect(JSON.stringify(getScanHistory().slice(-3))).not.toMatch(/fixture|synthetic|J:/i);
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

it("keeps a targeted Retry during a busy scan and a scheduled tick without retrying other rejected accounts", async () => {
  const { retryFolder } = await import("./settings/connection");
  vi.useFakeTimers();
  const unit = newUnit("Synthetic", "edge");
  const a = newSource(unit, "J:\\QA", "network");
  const b = newSource(unit, "K:\\QA", "network");
  const local = newSource(unit, "/synthetic/qa");
  state.config = normalizeConfig({
    ...DEFAULT,
    sync: "1",
    schemaVersion: 2,
    units: [unit],
    sources: [local, a, b],
    assignments: {},
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.config));
  let finish!: (r: FolderStart) => void;
  const busy = new Promise<FolderStart>((resolve) => {
    finish = resolve;
  });
  const start = vi.fn(async (s: typeof a): Promise<FolderStart> =>
    s.id === local.id
      ? { ok: true, id: "local", total: 0 }
      : {
          ok: false,
          error: "Synthetic",
          diagnostic: { code: "network-login-failed", nativeCode: 86 },
        },
  );
  Object.assign(window, {
    ctqaDesktop: {
      startFolderScan: start,
      endFolderScan: vi.fn(),
      nextFolderBatch: async () => ({ files: [], unreadableFiles: [], unchanged: 0, done: true }),
    },
  });
  try {
    await act(async () => {
      renderHook(() => useFolderReader(undefined, true));
    });
    start.mockClear().mockReturnValueOnce(busy);
    await act(async () => retryFolder(local.id!));
    await act(async () => retryFolder(a.id!));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(start).toHaveBeenCalledOnce();
    await act(async () => finish({ ok: true, id: "local", total: 0 }));
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ id: a.id }), true);
    expect(start.mock.calls.some(([s]) => s.id === b.id)).toBe(false);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
it("keeps retrying a temporary network outage, scans on recovery and isolates denied logins", async () => {
  const { retryFolder } = await import("./settings/connection");
  const { refreshSchedule } = await import("@/lib/qa-refresh-clock");
  vi.useFakeTimers();
  const u = newUnit("Synthetic", "drive");
  const a = newSource(u, String.raw`\\synthetic\qa`, "network");
  const b = newSource(u, String.raw`\\synthetic\denied`, "network");
  const local = newSource(u, "/synthetic/reports");
  state.config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [u],
    sources: [a, b, local],
    assignments: {},
  });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.config));
  let ready = false;
  const start = vi.fn(async (s: typeof a) => {
    if (s.id === b.id || (s.id === a.id && !ready))
      return {
        ok: false,
        error: "Synthetic",
        diagnostic: { code: s.id === b.id ? "network-login-failed" : "folder-unavailable" },
      };
    return { ok: true, id: s.id, total: 0 };
  });
  const next = vi.fn(async (_id: string) => ({
    files: [],
    unreadableFiles: [],
    unchanged: 0,
    done: true,
  }));
  Object.assign(window, {
    ctqaDesktop: { startFolderScan: start, nextFolderBatch: next, endFolderScan: vi.fn() },
  });
  try {
    await act(async () => {
      renderHook(() => useFolderReader(undefined, true));
    });
    expect(start.mock.calls[0]?.[0].id).toBe(local.id);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ id: local.id }), false);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ id: a.id }), true);
    expect(refreshSchedule()?.interval).toBe("5");
    expect(getScanHistory().at(-1)?.trigger).toBe("startup");
    for (const delay of [30, 60, 120])
      await act(async () => vi.advanceTimersByTimeAsync(delay * 1000));
    expect(start.mock.calls.filter(([s]) => s.id === a.id)).toHaveLength(4);
    expect(getScanHistory().at(-1)?.trigger).toBe("recovery");
    ready = true;
    await act(async () => vi.advanceTimersByTimeAsync(90000));
    expect(next).toHaveBeenCalledWith(a.id);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ id: a.id }), false);
    expect(getScanHistory().at(-1)?.trigger).toBe("scheduled");
    expect(start.mock.calls.filter(([s]) => s.id === b.id)).toHaveLength(1);
    start.mockClear();
    await act(async () => retryFolder(a.id!));
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: a.id }), true);
    expect(getScanHistory().at(-1)?.trigger).toBe("manual");
    start.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(211000));
    expect(start).not.toHaveBeenCalled();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
