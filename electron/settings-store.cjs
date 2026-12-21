const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

/** Compare-and-swap Settings.json with exact recoverable preimages, including absence. */
function createSettingsStore(file, validate, { preimageDirectory, persistence = () => null } = {}) {
  const read = () => {
    const storage = persistence(); if (storage) return storage.read();
    try {
      return fs.readFileSync(file(), "utf8");
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  };
  const preflight = async (next, expected) => {
    if (next !== null && typeof next !== "string") throw new Error("Invalid settings transaction");
    if (next !== null) await validate(next);
    if (read() !== expected) throw new Error("Settings changed since the transaction began");
    if (next !== null && expected !== null) {
      const schema = await import("./unit-schema.mjs");
      schema.validateUnitTransition(
        schema.fromSettingsJson(expected),
        schema.fromSettingsJson(next),
      );
      if (read() !== expected) throw new Error("Settings changed since the transaction began");
    }
  };
  let writing = false;
  return {
    read,
    async write(next, expected) {
      if (writing) throw new Error("Another settings transaction is active");
      if (next !== null && typeof next !== "string")
        throw new Error("Invalid settings transaction");
      writing = true;
      try {
        await preflight(next, expected);
        const storage = persistence(); if (storage) { storage.write(next, expected); return; }
        const target = file(),
          directory = path.dirname(target);
        const backupDirectory = preimageDirectory ? preimageDirectory() : directory;
        if (typeof backupDirectory !== "string" || !path.isAbsolute(backupDirectory))
          throw new Error("Settings preimage directory is invalid");
        fs.mkdirSync(backupDirectory, { recursive: true });
        const location = fs.lstatSync(backupDirectory);
        if (
          !location.isDirectory() ||
          location.isSymbolicLink() ||
          (preimageDirectory && fs.realpathSync(backupDirectory) !== path.resolve(backupDirectory))
        )
          throw new Error("Settings preimage directory could not be verified");
        fs.mkdirSync(directory, { recursive: true });
        const preimage = JSON.stringify({ exists: expected !== null, text: expected });
        const hash = createHash("sha256").update(preimage).digest("hex");
        const backup = path.join(backupDirectory, `Settings.preimage.${hash}.json`);
        try {
          fs.writeFileSync(backup, preimage, { flag: "wx", mode: 0o600 });
        } catch (e) {
          if (e.code !== "EEXIST" || fs.readFileSync(backup, "utf8") !== preimage) throw e;
        }
        const backupStat = fs.lstatSync(backup);
        if (
          !backupStat.isFile() ||
          backupStat.isSymbolicLink() ||
          backupStat.nlink !== 1 ||
          fs.readFileSync(backup, "utf8") !== preimage
        )
          throw new Error("Settings preimage readback failed");
        if (next === null) {
          fs.rmSync(target, { force: true });
          return;
        }
        const temporary = `${target}.${randomUUID()}.tmp`;
        try {
          fs.writeFileSync(temporary, next, { flag: "wx", mode: 0o600 });
          fs.renameSync(temporary, target);
        } finally {
          fs.rmSync(temporary, { force: true });
        }
      } finally {
        writing = false;
      }
    },
  };
}
module.exports = { createSettingsStore };
