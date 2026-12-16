/** Participating same-origin writers only. This is not a filesystem snapshot. */
declare const admissionBrand: unique symbol;
export type QaWriteAdmission = { readonly [admissionBrand]: true };
const live = new WeakSet<object>();
const accepted = new Set<Promise<unknown>>();
let hold: object | undefined;
let committing = false;
let generation = 0;
export const qaWriteGeneration = () => generation;
export function invalidateQaWrites() {
  generation++;
}
export const qaCommitInProgress = () => committing;
export const qaWritesHeld = () => Boolean(hold);
export function assertQaWriteAdmission(token: QaWriteAdmission) {
  if (!token || !live.has(token)) throw new Error("WRITE_ADMISSION_REQUIRED");
}
export function qaCommit<T>(token: QaWriteAdmission, action: () => T): T {
  assertQaWriteAdmission(token);
  if (committing) throw new Error("WRITE_REENTRANT");
  committing = true;
  try {
    return action();
  } finally {
    committing = false;
  }
}
async function locked<T>(action: (token: QaWriteAdmission) => Promise<T>, signal?: AbortSignal) {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request)
    throw new Error(
      "LOCK_UNAVAILABLE: Safe settings locking is unavailable; settings remain unchanged",
    );
  if (signal?.aborted) throw new Error("WRITE_ABORTED");
  return locks.request(
    "ctqa-settings-v2",
    { mode: "exclusive", ...(signal ? { signal } : {}) },
    async () => {
      if (signal?.aborted) throw new Error("WRITE_ABORTED");
      const token = Object.freeze({}) as QaWriteAdmission;
      live.add(token);
      try {
        return await action(token);
      } finally {
        live.delete(token);
      }
    },
  );
}
export function withQaWriteAdmission<T>(
  action: (token: QaWriteAdmission) => Promise<T>,
  options: { signal?: AbortSignal } = {},
): Promise<T> {
  if (hold) return Promise.reject(new Error("WRITE_BUSY"));
  const result = locked(action, options.signal);
  accepted.add(result);
  void result.then(
    () => accepted.delete(result),
    () => accepted.delete(result),
  );
  return result;
}
/** Internal owned hold for later capture admission; exposes no capture/data API. */
export async function holdQaWrites(options: { signal?: AbortSignal } = {}) {
  if (hold) throw new Error("WRITE_BUSY");
  const owner = {};
  hold = owner;
  let released = false,
    running = 0;
  try {
    await Promise.allSettled([...accepted]);
    if (options.signal?.aborted) throw new Error("WRITE_ABORTED");
    return {
      run<T>(action: (token: QaWriteAdmission) => Promise<T>) {
        if (released || hold !== owner) return Promise.reject(new Error("WRITE_HOLD_EXPIRED"));
        running++;
        return locked(action, options.signal).finally(() => {
          running--;
        });
      },
      release() {
        if (running) throw new Error("WRITE_BUSY");
        if (!released) {
          released = true;
          if (hold === owner) hold = undefined;
        }
      },
    };
  } catch (error) {
    if (hold === owner) hold = undefined;
    throw error;
  }
}
