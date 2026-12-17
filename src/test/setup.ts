import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import "@testing-library/jest-dom/vitest";

// Folder-identity checks refuse a parent that changes while it is read. Give each worker
// its own temp parent so fixtures made by other workers cannot change it mid-check.
const workerTemp = path.join(tmpdir(), `ctqa-vitest-${process.env["VITEST_POOL_ID"] ?? "0"}`);
if (path.basename(tmpdir()) !== path.basename(workerTemp)) {
  fs.mkdirSync(workerTemp, { recursive: true });
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = workerTemp;
}

// Model the supported secure-browser Web Locks contract for jsdom provider tests.
// Actual platform availability/refusal is tested separately; no runtime claim.
let settingsLocks: Promise<unknown> = Promise.resolve();
Object.defineProperty(navigator, "locks", {
  configurable: true,
  value: {
    request: (_name: string, options: { signal?: AbortSignal }, action: () => Promise<unknown>) => {
      const result = settingsLocks.then(() => {
        if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        return action();
      });
      settingsLocks = result.catch(() => {});
      return result;
    },
  },
});

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});
