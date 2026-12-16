import type { UnitConfig } from "@/lib/qa-settings";
import type { FolderStart } from "@/lib/qa-desktop";
import { renderHook, act, cleanup } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { newUnit, newSource } from "@/lib/qa-identity";
import { normalizeConfig, DEFAULT, SETTINGS_KEY } from "@/lib/qa-settings";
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
