import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Only fresh synthetic files under the runner's temporary directory are touched.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-fs-probe-"));
const file = path.join(root, "synthetic.txt");
try {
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
  console.log(JSON.stringify({
    platform: process.platform,
    node: process.version,
    numeric: summarize(fs.lstatSync(file)),
    exact: summarize(fs.lstatSync(file, { bigint: true })),
    handle,
    directorySync,
    noFollowFlag: typeof fs.constants.O_NOFOLLOW,
  }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
