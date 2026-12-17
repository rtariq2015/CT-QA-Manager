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
    // One exact read answers everything, so identity and details cannot come from two files.
    expect(pathSpy.mock.calls.map((c) => c[1])).toEqual([{ bigint: true }]);
    expect(fdSpy.mock.calls.map((c) => c[1])).toEqual([{ bigint: true }]);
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
  expect(spy).toHaveBeenCalledTimes(1);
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
    expect(stat).toHaveBeenCalledTimes(1);
  } finally {
    await handle.close();
  }
});
it("distinct IDs collapsed by Number remain distinct when a path is swapped", () => {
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
  const before = ids.lstatSync(file),
    after = ids.lstatSync(file);
  expect(before.ino).toBe(`fs1:${a}`);
  expect(after.ino).toBe(`fs1:${b}`);
  expect(ids.same(before, after)).toBe(false);
});
it("keeps size, time and type values identical to Node's own, so saved fingerprints still match", async () => {
  const { root, file } = fixture();
  fs.mkdirSync(path.join(root, "folder"));
  fs.symlinkSync(file, path.join(root, "link"));
  const check = (target: string) => {
    const node = fs.lstatSync(target),
      ours = ids.lstatSync(target);
    for (const field of ["size", "nlink", "mode", "mtimeMs", "ctimeMs"] as const)
      expect(ours[field]).toBe(node[field]);
    expect([ours.isFile(), ours.isDirectory(), ours.isSymbolicLink()]).toEqual([
      node.isFile(),
      node.isDirectory(),
      node.isSymbolicLink(),
    ]);
  };
  for (const name of ["sample.pdf", "folder", "link"]) check(path.join(root, name));
  // Sub-millisecond, pre-1970 and far-future times.
  for (const seconds of [0, 0.001, 1.9999999, 1797466480.1234567, -1.25, -86400.000001, 4102444800])
    for (const step of [0, 0.0000001, 0.1, 0.3333333]) {
      fs.utimesSync(file, seconds + step, seconds + step);
      check(file);
    }
});
it.each(["dev", "ino", "size", "nlink", "mode", "mtimeNs", "ctimeNs"])(
  "refuses an answer whose %s is not an exact value",
  (field) => {
    const { file } = fixture(),
      stat = fs.lstatSync;
    vi.spyOn(fs, "lstatSync").mockImplementation(((...args: Parameters<typeof fs.lstatSync>) =>
      Object.assign(stat(...args)!, { [field]: 5 })) as typeof fs.lstatSync);
    expect(() => ids.lstatSync(file)).toThrow(/could not be verified/);
  },
);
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
