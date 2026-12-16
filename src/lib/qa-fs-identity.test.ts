import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ids = require("../../electron/fs-identity.cjs");
const fsp: typeof import("node:fs/promises") = require("node:fs/promises");
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(tmpdir(), "ctqa-ids-"));
  roots.push(root);
  const file = path.join(root, "sample.pdf");
  fs.writeFileSync(file, "synthetic");
  return { root, file };
}
it("authoritative bigint path and handle observations retain >2^53 identity while ordinary metadata/fingerprints stay numeric", async () => {
  const { file } = fixture(),
    high = 9007199255051789n;
  const lstat = fs.lstatSync,
    fstat = fs.fstatSync;
  const pathSpy = vi.spyOn(fs, "lstatSync").mockImplementation(((
    ...args: Parameters<typeof fs.lstatSync>
  ) => {
    const value = lstat(...args);
    if (!value) throw Error("SYNTHETIC_STAT_MISSING");
    if (typeof value.ino === "bigint") value.ino = high;
    return value;
  }) as typeof fs.lstatSync);
  const fdSpy = vi.spyOn(fs, "fstatSync").mockImplementation(((
    ...args: Parameters<typeof fs.fstatSync>
  ) => {
    const value = fstat(...args);
    if (typeof value.ino === "bigint") value.ino = high;
    return value;
  }) as typeof fs.fstatSync);
  const ordinary = fs.statSync(file),
    observed = ids.lstatSync(file),
    fd = fs.openSync(file, "r");
  try {
    const opened = ids.fstatSync(fd);
    expect(ids.same(observed, opened)).toBe(true);
    expect(observed.ino).toBe(`fs1:${high}`);
    expect(observed.size).toBe(ordinary.size);
    expect(observed.mtimeMs).toBe(ordinary.mtimeMs);
    expect(observed.ctimeMs).toBe(ordinary.ctimeMs);
    expect(pathSpy.mock.calls.map((c) => c[1])).toEqual([
      { bigint: true },
      undefined,
      { bigint: true },
    ]);
    expect(fdSpy.mock.calls.map((c) => c[1])).toEqual([
      { bigint: true },
      undefined,
      { bigint: true },
    ]);
  } finally {
    fs.closeSync(fd);
  }
  const asyncStat = fsp.stat,
    spy = vi.spyOn(fsp, "stat").mockImplementation((async (
      ...args: Parameters<typeof fsp.stat>
    ) => {
      const s = await asyncStat(...args);
      if (typeof s.ino === "bigint") s.ino = high;
      return s;
    }) as typeof fsp.stat);
  expect((await ids.stat(file)).ino).toBe(`fs1:${high}`);
  expect(spy).toHaveBeenCalledTimes(3);
  const handle = await fsp.open(file, "r"),
    real = handle.stat.bind(handle);
  try {
    const stat = vi.spyOn(handle, "stat").mockImplementation((async (
      ...args: Parameters<typeof handle.stat>
    ) => {
      const s = await real(...args);
      if (typeof s.ino === "bigint") s.ino = high;
      return s;
    }) as typeof handle.stat);
    expect(ids.same(await ids.handleStat(handle), observed)).toBe(true);
    expect(stat).toHaveBeenCalledTimes(3);
  } finally {
    await handle.close();
  }
});
it("distinct IDs collapsed by Number remain distinct and path/handle swaps refuse", () => {
  const a = 9007199255051788n,
    b = a + 1n;
  expect(Number(a)).toBe(Number(b));
  expect(ids.same({ dev: "fs1:3", ino: `fs1:${a}` }, { dev: "fs1:3", ino: `fs1:${b}` })).toBe(
    false,
  );
  const { file } = fixture(),
    stat = fs.lstatSync;
  let calls = 0;
  vi.spyOn(fs, "lstatSync").mockImplementation(((...args: Parameters<typeof fs.lstatSync>) => {
    const s = stat(...args);
    if (!s) throw Error("SYNTHETIC_STAT_MISSING");
    if (typeof s.ino === "bigint") s.ino = ++calls === 1 ? a : b;
    return s;
  }) as typeof fs.lstatSync);
  expect(() => ids.lstatSync(file)).toThrow(/could not be verified/);
});
it("safe legacy journal fields compare exactly without changing raw JSON; unsafe numbers and noncanonical tags refuse", () => {
  const raw = '{"path":"synthetic","dev":3,"ino":5}',
    parsed = JSON.parse(raw);
  expect(ids.same(parsed, { dev: "fs1:3", ino: "fs1:5" })).toBe(true);
  expect(JSON.stringify(parsed)).toBe(raw);
  expect(ids.identity(parsed)).toEqual({ dev: "fs1:3", ino: "fs1:5" });
  for (const ino of [
    Number.MAX_SAFE_INTEGER + 1,
    "fs1:05",
    "fs1:+5",
    "fs2:5",
    "fs1:0",
    "5",
    "fs1:18446744073709551616",
  ])
    expect(ids.valid({ dev: 3, ino })).toBe(false);
});
