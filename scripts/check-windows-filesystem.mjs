import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Only fresh synthetic files under the runner's temporary directory are touched.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-fs-probe-"));
const file = path.join(root, "synthetic.txt");
try {
  const selected = path.join(root, "selected");
  const appBase = path.join(root, "app");
  fs.mkdirSync(selected);
  fs.mkdirSync(appBase);
  fs.writeFileSync(file, "synthetic");
  const summarize = (value) => ({
    dev: String(value.dev),
    ino: String(value.ino),
    devType: typeof value.dev,
    inoType: typeof value.ino,
    devSafe: typeof value.dev === "number" && Number.isSafeInteger(value.dev),
    inoSafe: typeof value.ino === "number" && Number.isSafeInteger(value.ino),
    size: String(value.size),
    nlink: String(value.nlink),
  });
  const fd = fs.openSync(file, "r");
  let handle;
  try {
    handle = summarize(fs.fstatSync(fd, { bigint: true }));
  } finally {
    fs.closeSync(fd);
  }
  let directorySync;
  try {
    const dir = fs.openSync(root, "r");
    try {
      fs.fsyncSync(dir);
      directorySync = "supported";
    } finally {
      fs.closeSync(dir);
    }
  } catch (error) {
    directorySync = typeof error.code === "string" ? error.code : "unsupported";
  }
  const observeDirectory = (directory) => ({
    numericLstat: summarize(fs.lstatSync(directory)),
    exactLstat: summarize(fs.lstatSync(directory, { bigint: true })),
    numericStat: summarize(fs.statSync(directory)),
    exactStat: summarize(fs.statSync(directory, { bigint: true })),
    sameResolvedPath: path.relative(directory, fs.realpathSync(directory)) === "",
  });
  const ancestors = [];
  let current = selected;
  for (let ordinal = 0; ordinal < 16; ordinal++) {
    ancestors.push({ ordinal, ...observeDirectory(current) });
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  console.log(JSON.stringify({
    platform: process.platform,
    node: process.version,
    numeric: summarize(fs.lstatSync(file)),
    exact: summarize(fs.lstatSync(file, { bigint: true })),
    handle,
    directorySync,
    noFollowFlag: typeof fs.constants.O_NOFOLLOW,
    selected: observeDirectory(selected),
    appBase: observeDirectory(appBase),
    ancestors,
  }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
