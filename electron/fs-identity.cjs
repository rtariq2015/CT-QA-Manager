"use strict";
const fs = require("node:fs");
const promises = require("node:fs/promises");
const MAX = (1n << 64n) - 1n;
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const fail = () => {
  throw Object.assign(new Error("Filesystem identity could not be verified"), {
    code: "source-unsafe",
  });
};
function value(v) {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v < 0) fail();
    return BigInt(v); // Legacy SAFE journal observations only, never rounded numbers.
  }
  if (typeof v !== "string" || !/^fs1:(0|[1-9][0-9]{0,19})$/.test(v)) fail();
  const n = BigInt(v.slice(4));
  if (n > MAX) fail();
  return n;
}
function raw(v) {
  if (typeof v !== "bigint" || v < 0n || v > MAX) fail();
  return v;
}
function identity(stat) {
  const dev = value(stat?.dev),
    ino = value(stat?.ino);
  if (ino === 0n) fail();
  return { dev: `fs1:${dev}`, ino: `fs1:${ino}` };
}
function valid(stat) {
  try {
    identity(stat);
    return true;
  } catch {
    return false;
  }
}
function same(a, b) {
  try {
    const x = identity(a),
      y = identity(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}
const milliseconds = (ns) => {
  if (typeof ns !== "bigint") fail();
  const part = ((ns % 1_000_000_000n) + 1_000_000_000n) % 1_000_000_000n;
  // The same arithmetic Node uses for mtimeMs and ctimeMs, so saved fingerprints stay equal.
  return Number((ns - part) / 1_000_000_000n) * 1000 + Number(part) / 1_000_000;
};
/**
 * One bigint read supplies both the exact identity and the ordinary size and time values.
 * A single read cannot mix two files, and a network folder is asked once instead of three times.
 */
function observed(stat) {
  raw(stat.dev);
  if (raw(stat.ino) === 0n) fail();
  const number = (value) => {
    if (typeof value !== "bigint" || value < 0n || value > SAFE) fail();
    return Number(value);
  };
  return {
    dev: `fs1:${stat.dev}`,
    ino: `fs1:${stat.ino}`,
    size: number(stat.size),
    nlink: number(stat.nlink),
    mode: number(stat.mode),
    mtimeMs: milliseconds(stat.mtimeNs),
    ctimeMs: milliseconds(stat.ctimeNs),
    isFile: () => stat.isFile(),
    isDirectory: () => stat.isDirectory(),
    isSymbolicLink: () => stat.isSymbolicLink(),
  };
}
const exact = { bigint: true };
module.exports = {
  identity,
  valid,
  same,
  statSync: (p) => observed(fs.statSync(p, exact)),
  lstatSync: (p) => observed(fs.lstatSync(p, exact)),
  fstatSync: (fd) => observed(fs.fstatSync(fd, exact)),
  stat: async (p) => observed(await promises.stat(p, exact)),
  lstat: async (p) => observed(await promises.lstat(p, exact)),
  handleStat: async (handle) => observed(await handle.stat(exact)),
};
