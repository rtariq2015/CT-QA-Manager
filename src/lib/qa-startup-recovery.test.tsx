import { act, renderHook, waitFor, cleanup } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QaProvider, useQa } from "./qa-store";
import { parseSiemensPages } from "./qa-parser";
import { DEFAULT, normalizeConfig, buildSettingsJson, SETTINGS_KEY } from "./qa-settings";
import { SETTINGS_JOURNAL } from "./qa-settings-transaction";
import { importsReady, pauseImports } from "./qa-import-gate";
const wrapper = ({ children }: { children: ReactNode }) => (
  <StrictMode>
    <QaProvider>{children}</QaProvider>
  </StrictMode>
);
afterEach(() => {
  cleanup();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  localStorage.clear();
  pauseImports();
  vi.restoreAllMocks();
});
it.each([false, true])(
  "installs recovered filings only after delayed native recovery under StrictMode (fail %s)",
  async (fail) => {
    localStorage.clear();
    pauseImports();
    const config = normalizeConfig({ ...DEFAULT, sources: [] }),
      native = buildSettingsJson(config),
      pre = JSON.stringify(config);
    localStorage.setItem(SETTINGS_KEY, pre);
    localStorage.setItem("qa-filings", '{"r42":"Daily"}');
    localStorage.setItem(
      SETTINGS_JOURNAL,
      JSON.stringify({
        version: 2,
        pre: { settings: pre, filings: '{"r42":"Monthly"}', native },
        written: native,
      }),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const report = {
      ...parseSiemensPages(
        [
          {
            page: 1,
            lines: [
              "Product Name SOMATOM Drive",
              "2026-11-11 07:05:14",
              "Quality Daily Noise",
              "Test Results NOT OK",
            ],
          },
        ],
        "synthetic.pdf",
        1,
      ),
      id: "r42",
    };
    const bridge = {
      readSettings: vi.fn(async () => {
        await gate;
        if (fail) throw Error("synthetic native recovery failure");
        return native;
      }),
      compareSettings: vi.fn(async () => {}),
      listCatalog: vi.fn(async () => [report]),
      listFailedImports: vi.fn(async () => []),
    };
    (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = bridge;
    const writes = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() => useQa(), { wrapper });
    expect(result.current.settingsReady).toBe(false);
    expect(importsReady()).toBe(false);
    expect(result.current.overrides).toEqual({});
    await act(async () => release());
    if (fail) {
      await waitFor(() =>
        expect(result.current.startupError).toContain("synthetic native recovery failure"),
      );
      expect(importsReady()).toBe(false);
      expect(result.current.settingsReady).toBe(false);
      expect(localStorage.getItem(SETTINGS_JOURNAL)).not.toBeNull();
    } else {
      await waitFor(() => expect(result.current.settingsReady).toBe(true));
      expect(result.current.overrides).toEqual({ r42: "Monthly" });
      expect(result.current.reports).toHaveLength(1);
      expect(result.current.reports[0]).toMatchObject({
        id: "r42",
        type: "Monthly",
        printedStatus: "NOT OK",
      });
      expect(JSON.parse(localStorage.getItem("qa-filings")!)).toEqual({
        r42: "Monthly",
      });
      expect(importsReady()).toBe(true);
    }
    expect(
      writes.mock.calls
        .filter(([key]) => key === "qa-filings")
        .every(([, value]) => value === '{"r42":"Monthly"}'),
    ).toBe(true);
  },
);
