"use strict";
/** One main-process participating writer authority; no renderer capture API. */
function createWriteBarrier({ hasLeases = () => false, available = () => {} } = {}) {
  let tail = Promise.resolve(),
    reservation,
    generation = 0;
  const pending = new Set();
  function busy() {
    throw new Error("WRITE_BUSY: native work is reserved");
  }
  // `alongside` is for work that writes nothing but may wait a long time for a network folder.
  // A reservation still waits for it, but saves do not queue behind it.
  function accept(action, { alongside = false } = {}) {
    if (reservation) return Promise.reject(new Error("WRITE_BUSY: native work is reserved"));
    const run = (alongside ? Promise.resolve() : tail).then(action);
    pending.add(run); // Synchronous acceptance, including work not yet started.
    if (!alongside) tail = run.catch(() => {});
    return run.finally(() => {
      pending.delete(run);
      generation++;
    });
  }
  async function reserve(kind = "capture") {
    if (reservation) busy();
    const owner = {};
    reservation = owner;
    let released = false,
      active = false;
    try {
      await Promise.allSettled([...pending]);
      if (kind === "capture") {
        available();
        if (hasLeases()) throw new Error("WRITE_BUSY: folder scan active");
      }
      return {
        get generation() {
          return generation;
        },
        async run(action) {
          if (released || reservation !== owner || active) busy();
          active = true;
          try {
            return await action();
          } finally {
            active = false;
            generation++;
          }
        },
        release() {
          if (active) throw new Error("WRITE_BUSY: admitted work has not settled");
          if (!released) {
            released = true;
            if (reservation === owner) reservation = undefined;
          }
        },
      };
    } catch (error) {
      if (reservation === owner) reservation = undefined;
      throw error;
    }
  }
  return {
    run: accept,
    reserve,
    async maintenance(action) {
      const owner = await reserve("maintenance");
      try {
        return await owner.run(action);
      } finally {
        owner.release();
      }
    },
    async drain() {
      await Promise.allSettled([...pending]);
    },
    assertOpen() {
      if (reservation) busy();
    },
    get generation() {
      return generation;
    },
    get pending() {
      return pending.size;
    },
  };
}
module.exports = { createWriteBarrier };
