import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { nativeFolderHarness } from "@/test/native-folder-harness";
import { DEFAULT, normalizeConfig } from "./qa-settings";
import { newSource, newUnit } from "./qa-identity";

const promises: typeof import("node:fs/promises") = createRequire(import.meta.url)(
  "node:fs/promises",
);
afterEach(() => vi.restoreAllMocks());
it.each([0, Number.MAX_SAFE_INTEGER + 1])(
  "preserves unsupported root identity diagnostic and releases native startup lease (ino %s)",
  async (ino) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa01a-root-"));
    try {
      const unit = newUnit("Synthetic Drive", "drive"),
        source = newSource(unit, dir);
      const config = normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        sources: [source],
        assignments: {},
      });
      expect(await promises.readdir(dir)).toEqual([]);
      const native = nativeFolderHarness(config),
        stat = promises.stat;
      const spy = vi.spyOn(promises, "stat").mockImplementation((async (
        ...args: Parameters<typeof promises.stat>
      ) => {
        const file = args[0];
        const value = await stat(...args);
        if (file === fs.realpathSync(dir)) Object.assign(value, { ino });
        return value;
      }) as typeof promises.stat);
      const failed = await native.start(source);
      spy.mockRestore();
      const retried = await native.start(source);
      expect(retried.ok).toBe(true);
      if (retried.ok) native.end(retried.id);
      expect(failed.ok).toBe(false);
      if (failed.ok) throw Error("Unsafe identity unexpectedly accepted");
      expect(failed.diagnostic.code).toBe("source-unsafe");
      expect(failed.error).toMatch(/could not be verified/i);
      expect(failed.error).not.toContain("could not be opened");
      expect(failed.error).not.toContain(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
it.each([
  ["ENOENT", "folder-not-found", "could not be found"],
  ["ENOTDIR", "folder-not-found", "could not be found"],
  ["EACCES", "folder-access-denied", "Access to the folder was denied"],
  ["EPERM", "folder-access-denied", "Access to the folder was denied"],
  ["EIO", "folder-unavailable", "could not be opened"],
  ["source-unsafe", "source-unsafe", "could not be verified"],
  ["folder-limit", "folder-limit", "More than 5,000 PDFs; choose a subfolder"],
])(
  "retains existing native %s mapping without exposing private paths",
  async (code, expected, message) => {
    const unit = newUnit("Synthetic Drive", "drive"),
      source = newSource(unit, "/synthetic/private-folder");
    const native = nativeFolderHarness(
      normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        sources: [source],
        assignments: {},
      }),
    );
    const result = await native.open(source, async () => {
      throw Object.assign(
        new Error(code === "folder-limit" ? message : "PRIVATE-SYNTHETIC /hidden/path"),
        { code },
      );
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw Error("Failure unexpectedly accepted");
    expect(result.diagnostic.code).toBe(expected);
    expect(result.error).toContain(message);
    expect(result.error).not.toContain("PRIVATE-SYNTHETIC");
    expect(result.error).not.toContain("/hidden/path");
  },
);
