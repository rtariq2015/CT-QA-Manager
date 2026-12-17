import { afterEach, expect, it, vi } from "vitest";
import {
  assertQaWriteAdmission,
  holdQaWrites,
  invalidateQaWrites,
  qaCommit,
  qaCommitInProgress,
  qaWriteGeneration,
  withQaWriteAdmission,
  type QaWriteAdmission,
} from "./qa-write-barrier";
import {
  captureImport,
  importsReady,
  pauseImports,
  resumeImports,
  withAdmittedImport,
} from "./qa-import-gate";
import { DEFAULT, normalizeConfig } from "./qa-settings";
import { persistSettings, recoverSettings, SETTINGS_JOURNAL } from "./qa-settings-transaction";
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
afterEach(() => {
  vi.restoreAllMocks();
  pauseImports();
});
it("drains accepted writers before an owned hold, refuses new work, and cannot clear recovery pause", async () => {
  const gate = deferred(),
    entered = deferred();
  const writer = withQaWriteAdmission(async () => {
    entered.release();
    await gate.promise;
  });
  await entered.promise;
  const reservation = holdQaWrites();
  await expect(withQaWriteAdmission(async () => 1)).rejects.toThrow("WRITE_BUSY");
  gate.release();
  await writer;
  const held = await reservation;
  try {
    resumeImports(normalizeConfig({ ...DEFAULT, sources: [] }));
    expect(importsReady()).toBe(false);
    expect(() => captureImport()).toThrow("WRITE_BUSY");
    pauseImports();
    await held.run(async (token) => {
      assertQaWriteAdmission(token);
    });
  } finally {
    held.release();
  }
  expect(importsReady()).toBe(false);
});
it("uses live explicit tokens for nested settings bodies, and refuses forged/expired tokens", async () => {
  let saved!: QaWriteAdmission;
  const data = new Map<string, string>();
  const io = {
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => {
      data.set(key, value);
    },
    remove: (key: string) => {
      data.delete(key);
    },
  };
  const config = normalizeConfig({ ...DEFAULT, sources: [] });
  await withQaWriteAdmission(async (token) => {
    saved = token;
    await recoverSettings(io, token);
    await persistSettings(io, config, undefined, undefined, undefined, token);
    qaCommit(token, () => expect(qaCommitInProgress()).toBe(true));
  });
  expect(data.has(SETTINGS_JOURNAL)).toBe(false);
  expect(() => assertQaWriteAdmission(saved)).toThrow("ADMISSION_REQUIRED");
  expect(() => assertQaWriteAdmission({} as QaWriteAdmission)).toThrow("ADMISSION_REQUIRED");
});
it("refuses unavailable/rejected locks and aborted queued work before callbacks", async () => {
  const locks = navigator.locks;
  const action = vi.fn(async () => 1);
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  try {
    await expect(withQaWriteAdmission(action)).rejects.toThrow("LOCK_UNAVAILABLE");
  } finally {
    Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
  }
  const gate = deferred(),
    entered = deferred(),
    abort = new AbortController();
  const first = withQaWriteAdmission(async () => {
    entered.release();
    await gate.promise;
  });
  await entered.promise;
  const next = withQaWriteAdmission(action, { signal: abort.signal });
  abort.abort();
  gate.release();
  await first;
  await expect(next).rejects.toThrow();
  expect(action).not.toHaveBeenCalled();
  vi.spyOn(navigator.locks, "request").mockRejectedValue(new Error("refused"));
  await expect(withQaWriteAdmission(action)).rejects.toThrow("refused");
  expect(action).not.toHaveBeenCalled();
});
it("captures the import epoch only after admission and invalidates participating installations", async () => {
  const config = normalizeConfig({ ...DEFAULT, sources: [] });
  resumeImports(config);
  const gate = deferred(),
    entered = deferred();
  const first = withQaWriteAdmission(async () => {
    entered.release();
    await gate.promise;
    pauseImports();
  });
  await entered.promise;
  const action = vi.fn(async () => 1),
    queued = withAdmittedImport({}, action);
  gate.release();
  await first;
  await expect(queued).rejects.toThrow(/recovery/);
  expect(action).not.toHaveBeenCalled();
  const generation = qaWriteGeneration();
  invalidateQaWrites();
  expect(qaWriteGeneration()).toBe(generation + 1);
});
