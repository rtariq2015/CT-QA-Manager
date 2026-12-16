import { act, cleanup, renderHook, waitFor, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { type ReactNode } from "react";
import { QaProvider, useQa } from "./qa-store";
import type { FailedImport } from "./qa-import-failure";
import { pauseImports } from "./qa-import-gate";
import { FailedImports } from "@/components/qa/FailedImports";
const wrapper = ({ children }: { children: ReactNode }) => <QaProvider>{children}</QaProvider>;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  pauseImports();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
const warning: FailedImport = {
  id: "a".repeat(64),
  fileName: "Inbox recovery required",
  at: "",
  code: "inbox-recovery",
  archived: false,
  inboxToken: "b".repeat(64),
  recovery: {
    reason: "metadata-unreadable",
    token: "b".repeat(64),
    artifacts: 2,
    canAcknowledge: true,
  },
};
it("failed native acknowledgement retains warning; success removes only its snapshot", async () => {
  const ack = vi.fn(async (): Promise<void> => {
    throw Error("SYNTHETIC denied acknowledgement");
  });
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
    readSettings: async () => null,
    compareSettings: async () => {},
    listCatalog: async () => [],
    listFailedImports: async () => [warning],
    reviewFailedImport: ack,
  };
  const h = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(h.result.current.failedImports).toHaveLength(1));
  await act(async () => {
    await expect(h.result.current.markFailedImportReviewed(warning)).rejects.toThrow();
  });
  expect(h.result.current.failedImports).toEqual([warning]);
  ack.mockImplementation(async () => {});
  await act(async () => h.result.current.markFailedImportReviewed(warning));
  expect(h.result.current.failedImports).toEqual([]);
  const changed = {
    ...warning,
    inboxToken: "c".repeat(64),
    recovery: { ...warning.recovery!, token: "c".repeat(64) },
  };
  act(() => h.result.current.addFailedImport(changed));
  expect(h.result.current.failedImports).toEqual([changed]);
});
it("recovery presentation exposes no PDF preview or invented report information", async () => {
  const open = vi.fn();
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
    readSettings: async () => null,
    compareSettings: async () => {},
    listCatalog: async () => [],
    listFailedImports: async () => [warning],
    openFailedImport: open,
  };
  render(
    <QaProvider>
      <FailedImports
        failures={[{ ...warning, recovery: { ...warning.recovery!, canAcknowledge: false } }]}
      />
    </QaProvider>,
  );
  expect(await screen.findByText(/Damaged or incomplete Inbox storage/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Acknowledge recovery warning" })).toBeDisabled();
  expect(document.querySelector("iframe")).toBeNull();
  expect(open).not.toHaveBeenCalled();
  expect(await screen.findByText(/1 Inbox recovery issue remains/)).toBeInTheDocument();
});
