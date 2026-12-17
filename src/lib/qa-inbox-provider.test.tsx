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
it("drops stored unreadable PDFs that were read since, and keeps the others", async () => {
  const stored = (id: string): FailedImport => ({
      id: id.repeat(64),
      fileName: `${id}.pdf`,
      at: "2026-07-01T06:00:00Z",
      code: "scanner-unrecognized",
      archived: true,
    }),
    list = vi.fn(async () => [stored("c"), stored("d"), warning]),
    settled = vi.fn(async (): Promise<string[]> => []);
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
    readSettings: async () => null,
    compareSettings: async () => {},
    listCatalog: async () => [],
    listFailedImports: list,
    settledFailedImports: settled,
  };
  const h = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(h.result.current.failedImports).toHaveLength(3));
  const sourceIssue: FailedImport = {
    id: "issue",
    fileName: "source.pdf",
    at: "2026-07-01T06:00:00Z",
    code: "archive-integrity",
    archived: false,
  };
  act(() => h.result.current.addFailedImport(sourceIssue));
  // No answer, as when the library cannot be reached, must never empty the list.
  await act(async () => h.result.current.refreshStoredFailures());
  expect(h.result.current.failedImports).toHaveLength(4);
  settled.mockImplementation(async () => ["c".repeat(64), warning.id, sourceIssue.id]);
  await act(async () => h.result.current.refreshStoredFailures());
  expect(settled).toHaveBeenLastCalledWith(["d".repeat(64), "c".repeat(64)]);
  expect(list).toHaveBeenCalledTimes(1);
  const left = h.result.current.failedImports.map((entry) => entry.fileName);
  expect(left).toContain("d.pdf");
  expect(left).toContain("source.pdf");
  expect(left).toContain(warning.fileName);
  expect(left).not.toContain("c.pdf");
});
it("replaces an earlier 'not matched' entry when the file turns out to be another model's", async () => {
  const binding = { sourceId: "source-a", unitId: "unit-a", bindingRevision: 1 },
    stored = (id: string, relativePath: string): FailedImport => ({
      id: id.repeat(64),
      fileName: relativePath,
      at: "2026-07-01T06:00:00Z",
      code: "scanner-unrecognized",
      archived: true,
      binding: { ...binding, relativePath },
    });
  (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop = {
    readSettings: async () => null,
    compareSettings: async () => {},
    listCatalog: async () => [],
    listFailedImports: async () => [stored("c", "moved.pdf"), stored("d", "other.pdf")],
  };
  const h = renderHook(() => useQa(), { wrapper });
  await waitFor(() => expect(h.result.current.failedImports).toHaveLength(2));
  act(() =>
    h.result.current.addFailedImport({
      id: "wrong",
      fileName: "moved.pdf",
      at: "2026-07-02T06:00:00Z",
      code: "wrong-scanner",
      archived: false,
      binding: { ...binding, relativePath: "moved.pdf" },
    }),
  );
  expect(h.result.current.failedImports.map((e) => [e.code, e.fileName])).toEqual([
    ["wrong-scanner", "moved.pdf"],
    ["scanner-unrecognized", "other.pdf"],
  ]);
});
