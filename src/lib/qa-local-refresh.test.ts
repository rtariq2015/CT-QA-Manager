import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import path from "node:path";

const { createLocalRefresh } = createRequire(import.meta.url)("../../electron/local-refresh.cjs");
afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers();
  const handle = Object.assign(new EventEmitter(), { close: vi.fn() });
  const watch = vi.fn(
    (_dir: string, _opts: object, _callback: (event: string, name: string) => void) => handle,
  );
  const refresh = createLocalRefresh(watch);
  const source = {
    id: "a",
    unitId: "s",
    path: path.resolve("synthetic"),
    kind: "local",
    bindingRevision: 1,
  };
  const config = { sync: "30", sources: [source], units: [{ id: "s" }] };
  const notify = vi.fn(),
    owner = {};
  const observe = (cfg: object = config) =>
    refresh.observe(owner, cfg, "a", path.join(source.path, "QA Library"), notify);
  return { refresh, source, config, notify, watch, handle, owner, observe };
}
it("coalesces nested changes, excludes archive writes and cancels stale bindings", () => {
  const { refresh, source, config, notify, watch, handle, observe } = setup();
  observe();
  const signal = watch.mock.calls[0]![2];
  signal("rename", "QA Library/copy.pdf");
  signal("rename", "QA State/ctqa.sqlite-journal");
  signal("change", "other.txt");
  vi.advanceTimersByTime(3000);
  expect(notify).not.toHaveBeenCalled();
  signal("rename", "new folder");
  signal("change", "new folder/new.PDF");
  vi.advanceTimersByTime(1999);
  expect(notify).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(notify).toHaveBeenCalledExactlyOnceWith("a", 1, true);
  signal("rename", "one.pdf");
  refresh.reconcile({ ...config, sources: [{ ...source, bindingRevision: 2 }] });
  signal("change", "two.pdf");
  vi.advanceTimersByTime(3000);
  expect(handle.close).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledOnce();
});
it("respects launch-only, network, disabled and retired settings and stops on failure", () => {
  const { observe, config, source, watch, handle, notify, refresh, owner } = setup();
  observe({ ...config, sync: "launch" });
  observe({ ...config, sources: [{ ...source, kind: "network" }] });
  observe({ ...config, sources: [{ ...source, enabled: false }] });
  observe({ ...config, units: [{ id: "s", retired: true }] });
  expect(watch).not.toHaveBeenCalled();
  observe();
  handle.emit("error", new Error("unmounted"));
  expect(notify).toHaveBeenCalledExactlyOnceWith("a", 1, false);
  observe();
  refresh.dispose(owner);
  expect(handle.close).toHaveBeenCalledTimes(2);
});
it("keeps change hints for one matching scan only", () => {
  const { observe, watch, config, source } = setup();
  observe();
  watch.mock.calls[0]![2]("change", "New.PDF");
  expect(observe().has("new.pdf")).toBe(true);
  expect(observe().size).toBe(0);
  expect(observe({ ...config, sources: [{ ...source, bindingRevision: 2 }] })).toBeUndefined();
});
