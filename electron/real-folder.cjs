"use strict";
const { realpath: resolvePath } = require("node:fs");
const { promisify } = require("node:util");

const HOLD_MS = 30_000;
const MAX_HOLD_MS = 5 * 60_000;

// The callback form follows links exactly as realpathSync does. fs.promises.realpath would also
// translate Windows mapped drives, which would change which folders count as the same one.
const followLinks = promisify(resolvePath);

/**
 * Resolves a configured folder to its real location, or undefined when it cannot be reached.
 * An unreachable network folder can take a long time to answer, so checks never block the app,
 * simultaneous checks share one request, and "unreachable" is remembered for a short while.
 * A folder that answers is never remembered. `fresh` ignores an earlier "unreachable".
 */
function createRealFolder({ realpath = followLinks, now = Date.now } = {}) {
  const known = new Map();
  return (folder, { fresh = false } = {}) => {
    const prior = known.get(folder);
    if (prior && (prior.until === undefined || (!fresh && now() < prior.until)))
      return prior.result;
    const entry = { until: undefined },
      started = now();
    entry.result = (async () => realpath(folder))().then(
      (real) => {
        known.delete(folder);
        return real;
      },
      () => {
        const wait = Math.max(HOLD_MS, 10 * (now() - started));
        entry.until = now() + Math.min(wait, MAX_HOLD_MS);
        return undefined;
      },
    );
    known.set(folder, entry);
    return entry.result;
  };
}
module.exports = { createRealFolder };
