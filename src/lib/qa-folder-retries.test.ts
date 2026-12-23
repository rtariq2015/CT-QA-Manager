import { afterEach, expect, it, vi } from "vitest";
import { createFolderRetries } from "./qa-folder-retries";
const source = { id: "synthetic", name: "Synthetic", path: "/synthetic", kind: "local" as const };
afterEach(() => vi.useRealTimers());
it("coalesces requests, bounds retries and resets the budget after recovery", () => {
  vi.useFakeTimers();
  const ready = vi.fn(),
    retries = createFolderRetries(ready);
  retries.fail(source, "folder-unavailable");
  retries.fail(source, "folder-unavailable");
  vi.advanceTimersByTime(30_000);
  expect(ready).toHaveBeenCalledExactlyOnceWith(source.id);
  retries.fail(source, "folder-unavailable");
  vi.advanceTimersByTime(60_000);
  expect(ready).toHaveBeenCalledTimes(2);
  retries.fail(source, "folder-unavailable");
  vi.advanceTimersByTime(120_000);
  expect(ready).toHaveBeenCalledTimes(2);
  retries.recover(source.id);
  retries.fail(source, "folder-not-found");
  vi.advanceTimersByTime(30_000);
  expect(ready).toHaveBeenCalledTimes(3);
  retries.dispose();
});
it("cancels stale bindings, disabled, removed and recovered folders; never retries auth errors", () => {
  vi.useFakeTimers();
  const ready = vi.fn(),
    retries = createFolderRetries(ready);
  for (const next of [
    { ...source, enabled: false },
    { ...source, path: "/other" },
  ]) {
    retries.fail(source, "folder-unavailable");
    retries.reconcile([next]);
    vi.advanceTimersByTime(60_000);
  }
  retries.fail(source, "folder-unavailable");
  retries.reconcile([]);
  retries.fail(source, "folder-unavailable");
  retries.recover(source.id);
  retries.fail({ ...source, enabled: false }, "folder-unavailable");
  retries.fail(source, "network-login-failed");
  retries.fail(source, "network-login-unknown");
  vi.advanceTimersByTime(120_000);
  expect(ready).not.toHaveBeenCalled();
  retries.dispose();
});
it.each(["guest-blocked", "credential-conflict", "network-login-failed", "folder-access-denied"])(
  "cancels scheduled reconnect on %s",
  (code) => {
    vi.useFakeTimers();
    const ready = vi.fn(),
      retries = createFolderRetries(ready);
    retries.fail(source, "folder-unavailable");
    retries.fail(source, code);
    vi.advanceTimersByTime(65000);
    expect(ready).not.toHaveBeenCalled();
    retries.dispose();
  },
);
it("uses a pending network attempt once when online without retrying local folders or login errors", () => {
  vi.useFakeTimers();
  const ready = vi.fn(),
    retries = createFolderRetries(ready);
  const net = { ...source, id: "net", kind: "network" as const },
    denied = { ...net, id: "denied" };
  retries.fail(net, "folder-unavailable");
  retries.fail(source, "folder-not-found");
  retries.fail(denied, "guest-blocked");
  retries.online([{ ...net, path: "changed" }]);
  expect(ready).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) {
    retries.online([source, net, denied]);
    retries.fail(net, "folder-unavailable");
  }
  expect(ready.mock.calls).toEqual([["net"], ["net"]]);
  vi.advanceTimersByTime(60000);
  expect(ready.mock.calls.at(-1)).toEqual([source.id]);
  retries.dispose();
});

it("backs off for a mapped drive and cancels long recovery after sign-in failure", () => {
  vi.useFakeTimers();
  const ready = vi.fn(),
    retries = createFolderRetries(ready);
  const net = { ...source, kind: "network" as const, path: "Z:\\QA" };
  for (const elapsed of [30, 60, 120, 300, 300]) {
    ready.mockClear();
    retries.fail(net, "folder-unavailable");
    vi.advanceTimersByTime(elapsed * 1000 - 1);
    expect(ready).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ready).toHaveBeenCalledExactlyOnceWith(net.id);
  }
  retries.fail(net, "folder-unavailable");
  retries.fail(net, "credential-conflict");
  expect(retries.blocked(net)).toBe(true);
  vi.advanceTimersByTime(600000);
  expect(ready).toHaveBeenCalledTimes(1);
  retries.recover(net.id);
  expect(retries.blocked(net)).toBe(false);
  retries.dispose();
});
