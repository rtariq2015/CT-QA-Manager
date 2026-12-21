"use strict";
const { realpath: resolvePath } = require("node:fs");
const { promisify } = require("node:util");

// The callback form follows links exactly as realpathSync does. fs.promises.realpath would also
// translate Windows mapped drives, which would change which folders count as the same one.
const followLinks = promisify(resolvePath);

// Background checks at one time. Each can hold one of Node's four file threads until Windows
// gives up on the folder, and the scan needs the others.
const BACKGROUND_CHECKS = 2;
// Repeated checks keep the last answer current. After a pause this long it may be out of date.
const PAUSE_MS = 60_000;

/**
 * Resolves a configured folder to its real location, or undefined when it cannot be reached.
 * An unreachable network folder can take a long time to answer. Once one has failed, later
 * checks do not wait for it: each one asks again in the background, so the folder counts from
 * the next check after it answers. `fresh`, and the first check after a pause, always ask again
 * and wait up to five seconds for that answer. A timed-out OS call may finish later.
 */
function createRealFolder({ realpath = followLinks, now = Date.now, timeoutMs = 5_000 } = {}) {
  const unreachable = new Set(),
    queued = new Set(),
    asking = new Set(),
    latest = new Map(),
    checked = new Map();
  const ask = async (folder) => {
    const turn = (latest.get(folder) ?? 0) + 1;
    latest.set(folder, turn);
    let real;
    try {
      real = await realpath(folder);
    } catch {
      /* Unreachable: the caller sees undefined. */
    }
    // A slow earlier answer must not replace a later one.
    if (latest.get(folder) === turn) {
      if (real) unreachable.delete(folder);
      else unreachable.add(folder);
    }
    return real;
  };
  const askQueued = () => {
    for (const folder of queued) {
      if (asking.size >= BACKGROUND_CHECKS) return;
      queued.delete(folder);
      asking.add(folder);
      void ask(folder).finally(() => {
        asking.delete(folder);
        askQueued();
      });
    }
  };
  return async (folder, { fresh = false } = {}) => {
    const paused = Math.abs(now() - (checked.get(folder) ?? -Infinity)) > PAUSE_MS;
    try {
      if (fresh || paused || !unreachable.has(folder)) {
        let timer;
        try {
          return await Promise.race([
            ask(folder),
            new Promise((resolve) => { timer = setTimeout(() => { unreachable.add(folder); resolve(undefined); }, timeoutMs); }),
          ]);
        } finally { clearTimeout(timer); }
      }
      if (!asking.has(folder)) queued.add(folder);
      askQueued();
      return undefined;
    } finally {
      checked.set(folder, now());
    }
  };
}
module.exports = { createRealFolder };
