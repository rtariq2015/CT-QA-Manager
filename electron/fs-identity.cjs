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
function observed(before, metadata, after) {
  for (const s of [before, after]) {
    raw(s.dev);
    if (raw(s.ino) === 0n) fail();
  }
  if (before.dev !== after.dev || before.ino !== after.ino || before.mode !== after.mode) fail();
  for (const field of ["size", "nlink", "mode"]) {
    if (
      typeof after[field] !== "bigint" ||
      after[field] < 0n ||
      after[field] > SAFE ||
      metadata[field] !== Number(after[field])
    )
      fail();
  }
  if (!Number.isFinite(metadata.mtimeMs) || !Number.isFinite(metadata.ctimeMs)) fail();
  if (before.isFile() || after.isFile()) {
    for (const field of ["size", "nlink", "mtimeNs", "ctimeNs"])
      if (typeof before[field] !== "bigint" || before[field] !== after[field]) fail();
  }
  // Preserve ordinary Number size/time metadata and its existing fingerprint bytes.
  // Only identities come from bigint observations, including both handle anchors.
  metadata.dev = `fs1:${after.dev}`;
  metadata.ino = `fs1:${after.ino}`;
  return metadata;
}
function sync(read) {
  const before = read({ bigint: true }),
    metadata = read(),
    after = read({ bigint: true });
  return observed(before, metadata, after);
}
async function asyncRead(read) {
  const before = await read({ bigint: true }),
    metadata = await read(),
    after = await read({ bigint: true });
  return observed(before, metadata, after);
}
module.exports = {
  identity,
  valid,
  same,
  statSync: (p) => sync((o) => fs.statSync(p, o)),
  lstatSync: (p) => sync((o) => fs.lstatSync(p, o)),
  fstatSync: (fd) => sync((o) => fs.fstatSync(fd, o)),
  stat: (p) => asyncRead((o) => promises.stat(p, o)),
  lstat: (p) => asyncRead((o) => promises.lstat(p, o)),
  handleStat: (handle) => asyncRead((o) => handle.stat(o)),
};
