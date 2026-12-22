import { afterEach, it, expect, vi } from "vitest";
import { backupDue, completedHere, lastCompletion, lastRefresh, progressText } from "./qa-activity";
import type { Source } from "./qa-settings";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("distinguishes libraries, changed folders and full backups", () => {
  const data = new Map();
  vi.stubGlobal("window", { ctqaLibraryId: "one", ctqaPortableEnabled: true });
  vi.stubGlobal("localStorage", { setItem: data.set.bind(data), getItem: data.get.bind(data) });
  vi.useFakeTimers();
  const now = Date.now();
  const a = { unitId: "unit", id: "a", path: "synthetic", bindingRevision: 1 } as Source;
  const b = { ...a, id: "b" };
  completedHere(a, true);
  expect(lastCompletion(a, true)).toBe(now);
  expect(lastCompletion(a)).toBe(0);
  expect(lastCompletion({ ...a, bindingRevision: 2 }, true)).toBe(0);
  completedHere(a);
  expect(lastRefresh([a, b])).toBe(0);
  vi.advanceTimersByTime(1000);
  completedHere(b);
  expect(lastRefresh([a, b])).toBe(now);
  expect(lastRefresh([{ ...a, bindingRevision: 2 }])).toBe(0);
  expect(lastCompletion()).toBe(0);
  completedHere();
  expect(backupDue(lastCompletion())).toBe(false);
  vi.advanceTimersByTime(7 * 86400000);
  expect(backupDue(lastCompletion())).toBe(true);
  window.ctqaLibraryId = "two";
  expect(lastRefresh([a])).toBe(0);
  expect(lastCompletion()).toBe(0);
});
it("waits for a sample before estimating", () => {
  expect(progressText(1, 10, 10)).toContain("Estimating");
  expect(progressText(5, 10, 5000)).toBe("50% · About 5 sec left");
  expect(progressText(10, 10, 5000)).toContain("Finishing");
});
it("reads priority PDFs first and still verifies every path", async () => {
  const { createFolderScan } = createRequire(import.meta.url)("../../electron/folder-scan.cjs");
  const dir = await mkdtemp(path.join(tmpdir(), "qa-rank-"));
  try {
    for (const n of ["a", "b", "c"]) await writeFile(path.join(dir, n + ".pdf"), "synthetic");
    const check = vi.fn(() => false);
    const scan = await createFolderScan(dir, check, undefined, (_: string, name: string) =>
      "cba".indexOf(name.charAt(0)),
    );
    const result = await scan.next();
    expect(result.files.map((row: { name: string }) => row.name)).toEqual([
      "c.pdf",
      "b.pdf",
      "a.pdf",
    ]);
    expect(check).toHaveBeenCalledTimes(3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("checks changed fingerprints first and detects a file replaced after metadata prefetch", async () => {
  const { createFolderScan } = createRequire(import.meta.url)("../../electron/folder-scan.cjs");
  const dir = await mkdtemp(path.join(tmpdir(), "qa-known-"));
  try {
    const a = path.join(dir, "a.pdf"),
      b = path.join(dir, "b.pdf");
    await writeFile(a, "old");
    await writeFile(b, "new");
    const status = vi.fn(async () => {
      if (status.mock.calls.length === 1) await writeFile(a, "replacement");
      return true;
    });
    const scan = await createFolderScan(
      dir,
      status,
      undefined,
      () => 2,
      (file: string) => file.endsWith("a.pdf"),
    );
    const result = await scan.next();
    expect(status).toHaveBeenCalledTimes(2);
    expect(result.unchanged).toBe(1);
    expect(result.issues).toMatchObject([{ name: "a.pdf", code: "source-unsafe" }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
