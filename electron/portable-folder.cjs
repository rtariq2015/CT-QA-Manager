"use strict";
const path = require("node:path").win32;
const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");

// Check only the drive running this copy. Never search other drives, sign in,
// create a marker in an input folder, or guess from a scanner/folder name.
async function portableFolder(program, source, io = fs, system = process.env.SystemDrive || "C:") {
  const drive = program.slice(0, 2);
  if (
    !/^[a-z]:\\/i.test(program) ||
    drive.toUpperCase() === system.toUpperCase() ||
    source?.kind !== "local" ||
    typeof source.path !== "string" ||
    !source.id ||
    !source.unitId
  )
    return null;
  const saved = source.path.trim().replaceAll("/", "\\");
  const linked = source.portableFolderId;
  if (
    !/^[a-z]:\\./i.test(saved) ||
    (!linked && drive.toUpperCase() !== saved.slice(0, 2).toUpperCase())
  )
    return null;
  const parts = saved.slice(3).replace(/\\$/, "").split("\\");
  if (
    parts.some(
      (p) =>
        !p || /[:*?"<>|\x00-\x1f]|[ .]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
    )
  )
    return null;
  try {
    const app = await io.stat(program, { bigint: true });
    let candidate = drive + "\\",
      stat;
    for (const part of parts) {
      candidate = path.join(candidate, part);
      stat = await io.lstat(candidate, { bigint: true });
      if (stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== app.dev) return null;
    }
    if (!stat.dev || !stat.ino || path.relative(candidate, await io.realpath(candidate)))
      return null;
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          source.id,
          source.unitId,
          parts.join("\\").toLowerCase(),
          String(stat.dev),
          String(stat.ino),
        ]),
      )
      .digest("hex");
    if (linked && linked !== id) return null;
    return {
      path:
        drive.toUpperCase() === saved.slice(0, 2).toUpperCase()
          ? source.path
          : drive + saved.slice(2),
      id,
    };
  } catch {
    return null;
  }
}
module.exports = { portableFolder };
