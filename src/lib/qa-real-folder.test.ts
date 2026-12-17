import { expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
const { createRealFolder } = createRequire(import.meta.url)("../../electron/real-folder.cjs") as {
  createRealFolder(options?: {
    realpath?: (folder: string) => string | Promise<string>;
    now?: () => number;
  }): (folder: string, options?: { fresh?: boolean }) => Promise<string | undefined>;
};
const offline = () => Promise.reject(new Error("SYNTHETIC_OFFLINE"));

it("follows links like realpathSync and gives undefined for a missing folder", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-real-"));
  try {
    const target = path.join(dir, "scanner"),
      link = path.join(dir, "link");
    fs.mkdirSync(target);
    fs.symlinkSync(target, link, "dir");
    const realFolder = createRealFolder();
    expect(await realFolder(link)).toBe(fs.realpathSync(link));
    expect(await realFolder(path.join(dir, "absent"))).toBeUndefined();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
it("asks a reachable folder every time, so a changed link is noticed at once", async () => {
  let real = "/synthetic/a";
  const realFolder = createRealFolder({ realpath: () => real });
  expect(await realFolder("/synthetic/link")).toBe("/synthetic/a");
  real = "/synthetic/b";
  expect(await realFolder("/synthetic/link")).toBe("/synthetic/b");
});
it("shares one request between checks that overlap", async () => {
  let answer!: (folder: string) => void;
  const realpath = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
  const realFolder = createRealFolder({ realpath });
  const both = Promise.all([
    realFolder("/synthetic/a"),
    realFolder("/synthetic/a", { fresh: true }),
  ]);
  await vi.waitFor(() => expect(realpath).toHaveBeenCalledOnce());
  answer("/synthetic/real");
  expect(await both).toEqual(["/synthetic/real", "/synthetic/real"]);
  expect(realpath).toHaveBeenCalledOnce();
});
it("remembers an unreachable folder briefly, then asks again", async () => {
  let time = 0;
  const realpath = vi.fn<(folder: string) => Promise<string>>(offline);
  const realFolder = createRealFolder({ realpath, now: () => time });
  expect(await realFolder("/synthetic/off")).toBeUndefined();
  time = 29_999;
  expect(await realFolder("/synthetic/off")).toBeUndefined();
  expect(realpath).toHaveBeenCalledTimes(1);
  expect(await realFolder("/synthetic/other")).toBeUndefined();
  expect(realpath).toHaveBeenCalledTimes(2);
  // The folder being scanned, and a settings save, never rely on the remembered answer.
  realpath.mockResolvedValueOnce("/synthetic/real");
  expect(await realFolder("/synthetic/off", { fresh: true })).toBe("/synthetic/real");
  expect(await realFolder("/synthetic/off")).toBeUndefined();
  time += 30_000;
  realpath.mockResolvedValueOnce("/synthetic/real");
  expect(await realFolder("/synthetic/off")).toBe("/synthetic/real");
});
it("waits longer before asking a very slow folder again, up to five minutes", async () => {
  let time = 0;
  const slow = (takes: number) => () => {
    time += takes;
    return offline();
  };
  const realpath = vi.fn<(folder: string) => Promise<string>>(slow(20_000));
  const realFolder = createRealFolder({ realpath, now: () => time });
  await realFolder("/synthetic/slow");
  time += 199_999;
  await realFolder("/synthetic/slow");
  expect(realpath).toHaveBeenCalledTimes(1);
  time += 1;
  realpath.mockImplementation(slow(60_000));
  await realFolder("/synthetic/slow");
  expect(realpath).toHaveBeenCalledTimes(2);
  time += 5 * 60_000;
  await realFolder("/synthetic/slow");
  expect(realpath).toHaveBeenCalledTimes(3);
});
