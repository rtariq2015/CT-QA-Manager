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
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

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
it("stops waiting for a folder that failed, and sees it again once it answers", async () => {
  let answer!: (folder: string) => void;
  const realpath = vi.fn<(folder: string) => Promise<string>>(offline);
  const realFolder = createRealFolder({ realpath });
  expect(await realFolder("/synthetic/off")).toBeUndefined();
  expect(realpath).toHaveBeenCalledTimes(1);
  realpath.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  // These checks finish although the folder has not answered, and they share one question.
  expect(await realFolder("/synthetic/off")).toBeUndefined();
  expect(await realFolder("/synthetic/off")).toBeUndefined();
  expect(realpath).toHaveBeenCalledTimes(2);
  answer("/synthetic/real");
  await settle();
  realpath.mockResolvedValue("/synthetic/real");
  expect(await realFolder("/synthetic/off")).toBe("/synthetic/real");
});
it("asks an unreachable folder again at every check, with no waiting period", async () => {
  const realpath = vi.fn<(folder: string) => Promise<string>>(offline);
  const realFolder = createRealFolder({ realpath });
  for (let check = 1; check <= 4; check++) {
    expect(await realFolder("/synthetic/off")).toBeUndefined();
    await settle();
    expect(realpath).toHaveBeenCalledTimes(check);
  }
});
it("waits for the real answer when a fresh one is needed", async () => {
  const realpath = vi.fn<(folder: string) => Promise<string>>(offline);
  const realFolder = createRealFolder({ realpath });
  await realFolder("/synthetic/off");
  realpath.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve("/synthetic/real"), 20)),
  );
  expect(await realFolder("/synthetic/off", { fresh: true })).toBe("/synthetic/real");
  expect(await realFolder("/synthetic/off")).toBe("/synthetic/real");
});
it("does not let a slow earlier failure replace a later answer", async () => {
  let fail!: (error: Error) => void;
  const realpath = vi.fn<(folder: string) => Promise<string>>(offline);
  const realFolder = createRealFolder({ realpath });
  await realFolder("/synthetic/off");
  realpath.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  await realFolder("/synthetic/off");
  realpath.mockResolvedValue("/synthetic/real");
  expect(await realFolder("/synthetic/off", { fresh: true })).toBe("/synthetic/real");
  fail(new Error("SYNTHETIC_OFFLINE"));
  await settle();
  expect(await realFolder("/synthetic/off")).toBe("/synthetic/real");
});
it("asks two unreachable folders at a time, and each one gets its turn", async () => {
  const folders = ["a", "b", "c", "d", "e"].map((name) => `/synthetic/${name}`);
  const realpath = vi.fn<(folder: string) => Promise<string>>(offline);
  const realFolder = createRealFolder({ realpath });
  await Promise.all(folders.map((folder) => realFolder(folder)));
  realpath.mockClear();
  const failures: (() => void)[] = [];
  realpath.mockImplementation(
    () => new Promise((_, reject) => failures.push(() => reject(new Error("SYNTHETIC_OFFLINE")))),
  );
  const check = () => Promise.all(folders.map((folder) => realFolder(folder)));
  await check();
  const asked = () => realpath.mock.calls.map(([folder]) => folder);
  expect(asked()).toEqual(folders.slice(0, 2));
  for (let turn = 0; turn < 3; turn++) {
    failures.shift()!();
    await settle();
    await check();
  }
  expect(asked()).toEqual(folders);
});
it("waits for a new answer on the first check after a pause", async () => {
  let time = 0;
  const realpath = vi.fn<(folder: string) => Promise<string>>(offline);
  const realFolder = createRealFolder({ realpath, now: () => time });
  await realFolder("/synthetic/off");
  // Checks that keep coming never wait, however long the folder stays away.
  for (let check = 0; check < 5; check++) {
    time += 50_000;
    expect(await realFolder("/synthetic/off")).toBeUndefined();
    await settle();
  }
  realpath.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve("/synthetic/real"), 20)),
  );
  time += 60_001;
  expect(await realFolder("/synthetic/off")).toBe("/synthetic/real");
});
it("does not count its own slow answer as a pause", async () => {
  let time = 0;
  const realpath = vi.fn<(folder: string) => Promise<string>>(() => {
    time += 90_000;
    return offline();
  });
  const realFolder = createRealFolder({ realpath, now: () => time });
  await realFolder("/synthetic/off");
  realpath.mockImplementation(() => new Promise(() => {}));
  expect(await realFolder("/synthetic/off")).toBeUndefined();
});

it("awaits a slow identity answer past five seconds for both cold and fresh checks", async () => {
  vi.useFakeTimers();
  try {
    const realFolder = createRealFolder({
      realpath: async () =>
        new Promise<string>((resolve) => setTimeout(() => resolve("/synthetic/alias"), 6_000)),
    });
    for (const fresh of [false, true]) {
      let settled = false;
      const pending = realFolder("/synthetic/slow", { fresh }).then((answer) => {
        settled = true;
        return answer;
      });
      await vi.advanceTimersByTimeAsync(5_001);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(999);
      expect(await pending).toBe("/synthetic/alias");
    }
  } finally {
    vi.useRealTimers();
  }
});
