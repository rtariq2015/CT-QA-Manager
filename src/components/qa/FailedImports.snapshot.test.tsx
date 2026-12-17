import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FailedImport } from "@/lib/qa-import-failure";
import { FailedImports } from "./FailedImports";

const mocks = vi.hoisted(() => ({ review: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({ config: { units: [] }, markFailedImportReviewed: mocks.review }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toast } }));
const healthy: FailedImport = {
  id: "a".repeat(64),
  inboxToken: "b".repeat(64),
  fileName: "synthetic.pdf",
  code: "invalid-pdf",
  at: "2026-12-15T10:00:00Z",
  archived: true,
};
const recovery: FailedImport = {
  ...healthy,
  inboxToken: "c".repeat(64),
  code: "inbox-recovery",
  archived: false,
  recovery: {
    token: "c".repeat(64),
    reason: "metadata-unreadable",
    artifacts: 2,
    canAcknowledge: true,
  },
};
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:synthetic-preview"),
      revokeObjectURL: vi.fn(),
    }),
  );
  mocks.review.mockReset().mockResolvedValue(undefined);
  mocks.toast.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
function bridge(open = vi.fn(async () => new Uint8Array([1, 2, 3]).buffer)) {
  Object.assign(window, { ctqaDesktop: { openFailedImport: open } });
  return open;
}
it.each(["recovery", "verification"])(
  "removes old preview/download immediately on same-ID %s replacement",
  async (kind) => {
    const open = bridge();
    const h = render(<FailedImports failures={[healthy]} />);
    expect(await screen.findByTitle("Original failed import PDF")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Save original PDF" })).toBeInTheDocument();
    const next =
      kind === "recovery"
        ? recovery
        : { ...healthy, inboxToken: "d".repeat(64), code: "archive-integrity" as const };
    h.rerender(<FailedImports failures={[next]} />);
    expect(screen.queryByTitle("Original failed import PDF")).toBeNull();
    expect(screen.queryByRole("link", { name: "Save original PDF" })).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:synthetic-preview");
    expect(open).toHaveBeenCalledTimes(1);
  },
);
it.each(["resolve", "reject"])(
  "keeps replacement snapshot actionable when old acknowledgement later %ss",
  async (outcome) => {
    bridge();
    const pending = deferred<void>();
    mocks.review.mockReturnValueOnce(pending.promise);
    const h = render(<FailedImports failures={[recovery]} />);
    fireEvent.click(screen.getByRole("button", { name: "Acknowledge recovery warning" }));
    expect(screen.getByRole("button", { name: "Acknowledge recovery warning" })).toBeDisabled();
    const next = {
      ...recovery,
      inboxToken: "d".repeat(64),
      recovery: { ...recovery.recovery!, token: "d".repeat(64) },
    };
    h.rerender(<FailedImports failures={[next]} />);
    expect(screen.getByRole("button", { name: "Acknowledge recovery warning" })).toBeEnabled();
    const replacement = deferred<void>();
    mocks.review.mockReturnValueOnce(replacement.promise);
    fireEvent.click(screen.getByRole("button", { name: "Acknowledge recovery warning" }));
    expect(mocks.review).toHaveBeenLastCalledWith(next);
    expect(screen.getByRole("button", { name: "Acknowledge recovery warning" })).toBeDisabled();
    await act(async () => {
      if (outcome === "resolve") pending.resolve();
      else pending.reject(Error("SYNTHETIC old ack failure"));
    });
    expect(screen.getByRole("button", { name: "Acknowledge recovery warning" })).toBeDisabled();
    expect(mocks.toast).not.toHaveBeenCalled();
    await act(async () => replacement.resolve());
    expect(screen.getByRole("button", { name: "Acknowledge recovery warning" })).toBeEnabled();
    expect(screen.queryByTitle("Original failed import PDF")).toBeNull();
  },
);
it("discards deferred healthy bytes after replacement and keeps unsafe recovery disabled", async () => {
  const pending = deferred<ArrayBuffer>(),
    open = bridge(vi.fn(() => pending.promise));
  const h = render(<FailedImports failures={[healthy]} />);
  h.rerender(
    <FailedImports
      failures={[{ ...recovery, recovery: { ...recovery.recovery!, canAcknowledge: false } }]}
    />,
  );
  await act(async () => pending.resolve(new Uint8Array([1, 2, 3]).buffer));
  expect(open).toHaveBeenCalledTimes(1);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(screen.queryByTitle("Original failed import PDF")).toBeNull();
  expect(screen.getByRole("button", { name: "Acknowledge recovery warning" })).toBeDisabled();
});
it("retains healthy preview and releases busy state after normal acknowledgement", async () => {
  bridge();
  render(<FailedImports failures={[healthy]} />);
  expect(await screen.findByTitle("Original failed import PDF")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Mark reviewed" })).toBeEnabled());
  expect(mocks.review).toHaveBeenCalledWith(healthy);
});
it("explains why an existing saved copy was refused", () => {
  bridge();
  const refused: FailedImport = {
    id: "refused",
    fileName: "synthetic.pdf",
    code: "archive-integrity",
    reason: "source-differs",
    at: "2026-12-16T10:00:00Z",
    archived: false,
  };
  const { rerender } = render(<FailedImports failures={[refused]} />);
  expect(screen.getByText(/not the same as the saved copy/i)).toBeInTheDocument();
  rerender(<FailedImports failures={[{ ...refused, id: "other", reason: "unknown-reason" }]} />);
  expect(screen.queryByText(/unknown-reason/)).not.toBeInTheDocument();
});
