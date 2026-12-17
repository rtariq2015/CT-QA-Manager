import {
  assertQaWriteAdmission,
  qaWritesHeld,
  withQaWriteAdmission,
  type QaWriteAdmission,
} from "./qa-write-barrier";
import type { UnitConfig } from "./qa-settings";
import { bindingIsCurrent, type ImportBinding } from "./qa-identity";
let epoch = 0;
let registry: UnitConfig | undefined;
let active = 0;
const drained = new Set<() => void>();
export function pauseImports() {
  epoch++;
  registry = undefined;
}
export function resumeImports(config: UnitConfig) {
  epoch++;
  registry = config;
}
export function importsReady(binding: ImportBinding = {}) {
  return Boolean(!qaWritesHeld() && registry && bindingIsCurrent(registry, binding));
}
export function waitForImports(timeoutMs = 10000): Promise<void> {
  if (!active) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      drained.delete(done);
      resolve();
    };
    const timer = setTimeout(() => {
      drained.delete(done);
      reject(new Error("Active imports did not stop; settings remain paused and unchanged"));
    }, timeoutMs);
    drained.add(done);
  });
}
export function captureImport(binding: ImportBinding = {}, admission?: QaWriteAdmission) {
  if (admission) assertQaWriteAdmission(admission);
  else if (qaWritesHeld()) throw new Error("WRITE_BUSY");
  if (!registry)
    throw new Error("Settings/catalog recovery must complete before importing reports");
  const token = epoch,
    config = registry;
  let released = false;
  const check = () => {
    if (released || token !== epoch || !registry || !bindingIsCurrent(registry, binding))
      throw new Error("Source binding changed while reading; result discarded");
  };
  check();
  active++;
  const release = () => {
    if (released) return;
    released = true;
    active--;
    if (!active) for (const callback of [...drained]) callback();
  };
  return { config, check, release };
}

/** Admission ends before caller can await an identification/settings decision. */
export function withAdmittedImport<T>(
  binding: ImportBinding,
  action: (gate: ReturnType<typeof captureImport>) => Promise<T>,
) {
  return withQaWriteAdmission(async (admission) => {
    const gate = captureImport(binding, admission);
    try {
      return await action(gate);
    } finally {
      gate.release();
    }
  });
}
