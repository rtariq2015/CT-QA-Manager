const ids = require("./fs-identity.cjs");
const fs = require("node:fs");
const path = require("node:path");

/** The real local folder, never one reached through a link or another name. */
function localFolder(selected) {
  const full = path.resolve(selected);
  if (!path.isAbsolute(selected) || full !== selected)
    throw new Error("The chosen folder could not be verified; choose it again");
  let current = path.parse(full).root;
  for (const part of path.relative(current, full).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = ids.lstatSync(current);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      path.relative(current, fs.realpathSync(current))
    )
      throw new Error("Aliased or unverifiable setup folder refused");
  }
  fs.accessSync(full, fs.constants.R_OK);
  fs.readdirSync(full);
  return full;
}
/** A network share has no local path to walk. Every scan verifies the folder again before reading. */
async function networkFolder(selected) {
  const full = path.resolve(selected);
  await fs.promises.readdir(full);
  return full;
}

/** Chooses a scanner's existing report folder. It creates and saves nothing. */
function createFolderPicker({ journalPath, picker }) {
  /**
   * Versions 5.9.0 to 5.9.7 could create folders on some computers, never on Windows, and kept
   * this file until that was finished. One left behind means unfinished work nobody has checked,
   * so nothing is saved or scanned over it.
   */
  function assertAvailable() {
    try {
      ids.lstatSync(journalPath());
    } catch (error) {
      if (error.code === "ENOENT") return;
    }
    throw new Error(
      "An unfinished folder setup from an earlier version was found (ctqa-setup-journal.json). Saving and scanning stay paused",
    );
  }
  return {
    assertAvailable,
    async pick(requester) {
      const check = () => {
        requester.check();
        assertAvailable();
      };
      check();
      const selected = await picker();
      check();
      if (!selected) return null;
      if (!selected.startsWith("\\\\")) return localFolder(selected);
      const folder = await networkFolder(selected);
      check();
      return folder;
    },
  };
}
module.exports = { createFolderPicker };
