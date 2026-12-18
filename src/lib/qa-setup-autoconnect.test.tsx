import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QaProvider, useQa } from "./qa-store";
import { useFolderReader } from "@/components/qa/useFolderReader";
import { newUnit, newSource } from "./qa-identity";
import { normalizeConfig, DEFAULT, SETTINGS_KEY, buildSettingsJson } from "./qa-settings";
import { pauseImports } from "./qa-import-gate";
afterEach(() => {
  cleanup();
  localStorage.clear();
  pauseImports();
  vi.restoreAllMocks();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
it("does startup scanning once but does not reconnect when Settings Save restores readiness", async () => {
  const unit = newUnit("Synthetic", "xcite"),
    source = newSource(unit, "/synthetic/network", "network"),
    config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [unit],
      sources: [source],
      assignments: {},
      sync: "launch",
    });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
  let native = buildSettingsJson(config),
    block = false,
    release!: () => void;
  const hold = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  let gate = hold();
  const start = vi.fn(async () => ({ ok: true, id: "synthetic-scan", total: 0 })),
    end = vi.fn(async () => {}),
    saveLogin = vi.fn(),
    approveLegacyLogin = vi.fn();
  Object.assign(window, {
    ctqaDesktop: {
      readSettings: async () => native,
      compareSettings: async (expected: string | null, next: string | null) => {
        if (expected !== native) throw Error("stale synthetic settings");
        if (block) await gate;
        native = next!;
      },
      listCatalog: async () => [],
      listFailedImports: async () => [],
      startFolderScan: start,
      endFolderScan: end,
      nextFolderBatch: async () => ({ files: [], unreadableFiles: [], unchanged: 0, done: true }),
      saveLogin,
      approveLegacyLogin,
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
  const h = renderHook(() => ({ qa: useQa(), reader: useFolderReader(undefined, true) }), {
    wrapper,
  });
  await waitFor(() => expect(end).toHaveBeenCalledTimes(1));
  expect(start).toHaveBeenCalledTimes(1);
  block = true;
  let pending!: Promise<unknown>;
  act(() => {
    pending = h.result.current.qa.saveConfig({ ...h.result.current.qa.config, dueDay: 20 });
  });
  await waitFor(() => expect(h.result.current.qa.settingsReady).toBe(false));
  await act(async () => {
    release();
    await pending;
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(start).toHaveBeenCalledTimes(1);
  expect(saveLogin).not.toHaveBeenCalled();
  expect(approveLegacyLogin).not.toHaveBeenCalled();
  await act(async () => {
    window.dispatchEvent(new Event("ctqa:reconnect"));
  });
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(h.result.current.reader.busy).toBeNull());
  // Asked for while a save is still pausing the program: kept, and done once when it may read.
  gate = hold();
  act(() => {
    pending = h.result.current.qa.saveConfig({ ...h.result.current.qa.config, dueDay: 21 });
  });
  await waitFor(() => expect(h.result.current.qa.settingsReady).toBe(false));
  await act(async () => {
    window.dispatchEvent(new Event("ctqa:reconnect"));
  });
  expect(start).toHaveBeenCalledTimes(2);
  await act(async () => {
    release();
    await pending;
  });
  await waitFor(() => expect(start).toHaveBeenCalledTimes(3));
});
