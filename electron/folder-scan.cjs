const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { sourceFingerprint } = require("./catalog.cjs");

const MAX_FILES = 5000;
const BATCH_FILES = 8;
const BATCH_BYTES = 16 * 1024 * 1024;
const unsafe = () =>
  Object.assign(new Error("Source containment or identity could not be verified"), {
    code: "source-unsafe",
  });
function isContainedPath(root, file, paths = path) {
  const relative = paths.relative(root, file);
  return Boolean(
    relative &&
    relative !== ".." &&
    !relative.startsWith(".." + paths.sep) &&
    !paths.isAbsolute(relative),
  );
}
const samePath = (a, b) => path.relative(a, b) === "";
function sameIdentity(a, b) {
  return (
    Number.isSafeInteger(a.dev) &&
    Number.isSafeInteger(a.ino) &&
    a.ino > 0 &&
    a.dev === b.dev &&
    a.ino === b.ino
  );
}
async function step(context, operation) {
  context.check?.();
  const value = await operation();
  context.check?.();
  return value;
}
async function checkRoot(context) {
  if (
    !samePath(await step(context, () => fs.realpath(context.selected)), context.root) ||
    !sameIdentity(context.stat, await step(context, () => fs.stat(context.root)))
  )
    throw unsafe();
}
async function checkedPath(context, file, directory = false) {
  await checkRoot(context);
  if (!isContainedPath(context.root, file)) throw unsafe();
  const parts = path.relative(context.root, file).split(path.sep);
  let current = context.root,
    stat;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    stat = await step(context, () => fs.lstat(current));
    if (
      stat.isSymbolicLink() ||
      !samePath(current, await step(context, () => fs.realpath(current)))
    )
      throw unsafe();
    if (i < parts.length - 1 || directory) {
      if (!stat.isDirectory() || stat.dev !== context.stat.dev) throw unsafe();
      if (context.parents) {
        const previous = context.parents.get(current);
        if (!sameIdentity(stat, stat) || (previous && !sameIdentity(previous, stat)))
          throw unsafe();
        context.parents.set(current, stat);
      }
    } else if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      !sameIdentity(stat, stat) ||
      stat.dev !== context.stat.dev
    )
      throw unsafe();
  }
  return stat;
}
async function findPdfs(context, dir, files) {
  if (samePath(dir, context.root)) await checkRoot(context);
  else await checkedPath(context, dir, true);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  if (samePath(dir, context.root)) await checkRoot(context);
  else await checkedPath(context, dir, true);
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) files.push({ file, unsafe: true });
    else if (entry.isDirectory()) {
      try {
        await findPdfs(context, file, files);
      } catch (error) {
        if (error.code === "folder-limit") throw error;
        files.push({ file, unsafe: true });
      }
    } else if (entry.name.toLowerCase().endsWith(".pdf")) files.push({ file });
    if (files.length > MAX_FILES)
      throw Object.assign(
        new Error("This folder contains more than 5,000 PDFs. Select a scanner or date subfolder."),
        { code: "folder-limit" },
      );
  }
}
async function readStablePdf(context, file, before, fingerprint, maxBytes = Infinity) {
  context.check?.();
  if (!Number.isSafeInteger(before.size) || before.size < 0 || before.size > maxBytes)
    throw new Error("CAPTURE_FILE_LIMIT");
  // O_NOFOLLOW adds a kernel check where supported. Identity and parent checks
  // remain mandatory, including platforms without that flag.
  // Do not throw between acquiring the handle and entering its finally scope.
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    context.check?.();
    const opened = await step(context, () => handle.stat());
    if (
      !sameIdentity(before, opened) ||
      opened.nlink !== 1 ||
      !opened.isFile() ||
      !Number.isSafeInteger(opened.size) ||
      opened.size < 0 ||
      opened.size > maxBytes ||
      sourceFingerprint(file, opened) !== fingerprint
    )
      throw unsafe();
    const current = await checkedPath(context, file);
    if (!sameIdentity(opened, current) || sourceFingerprint(file, current) !== fingerprint)
      throw unsafe();
    const data = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await step(context, () =>
        handle.read(data, offset, data.length - offset, offset),
      );
      if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > data.length - offset)
        throw new Error("PDF changed during the scan");
      offset += bytesRead;
    }
    const eof = Buffer.alloc(1);
    if ((await step(context, () => handle.read(eof, 0, 1, offset))).bytesRead !== 0) throw unsafe();
    const after = await checkedPath(context, file);
    if (
      !sameIdentity(opened, after) ||
      fingerprint !== sourceFingerprint(file, await step(context, () => handle.stat())) ||
      fingerprint !== sourceFingerprint(file, after)
    )
      throw unsafe();
    return data;
  } finally {
    await handle.close();
  }
}
async function createFolderScan(dir, sourceStatus) {
  const root = await fs.realpath(dir);
  const context = { selected: path.resolve(dir), root, stat: await fs.stat(root) };
  if (!context.stat.isDirectory() || !sameIdentity(context.stat, context.stat)) throw unsafe();
  const paths = [];
  await findPdfs(context, root, paths);
  let index = 0;
  return {
    total: paths.length,
    async next() {
      const files = [],
        unreadableFiles = [],
        issues = [];
      let unchanged = 0,
        bytes = 0;
      for (let count = 0; count < BATCH_FILES && index < paths.length; count++) {
        const candidate = paths[index],
          file = candidate.file,
          name = path.basename(file);
        const relativePath = path.relative(root, file);
        try {
          if (candidate.unsafe) throw unsafe();
          const before = await checkedPath(context, file);
          const fingerprint = sourceFingerprint(file, before);
          const status = await sourceStatus(fingerprint);
          if (status === true || status?.state === "verified") {
            const current = await checkedPath(context, file);
            if (!sameIdentity(before, current) || fingerprint !== sourceFingerprint(file, current))
              throw unsafe();
            unchanged++;
          } else if (status?.state === "unverified") {
            unreadableFiles.push(name);
            issues.push({
              name,
              relativePath,
              code: "archive-integrity",
              reason: status.reason,
              reportIds: status.reportIds,
            });
          } else {
            if (files.length && bytes + before.size > BATCH_BYTES) break;
            const data = await readStablePdf(context, file, before, fingerprint);
            files.push({ name, data, sourceKey: fingerprint, relativePath });
            bytes += data.byteLength;
          }
        } catch (error) {
          unreadableFiles.push(name);
          issues.push({
            name,
            relativePath,
            code:
              error.code === "source-unsafe" || error.code === "ELOOP"
                ? "source-unsafe"
                : "pdf-read-failed",
          });
        }
        index++;
        if (bytes >= BATCH_BYTES) break;
      }
      return { files, unreadableFiles, issues, unchanged, done: index === paths.length };
    },
  };
}
/** Strict native capture context; ordinary source scans retain their existing selector semantics. */
async function createBoundedFileContext(dir, { check = () => {} } = {}) {
  const selected = path.resolve(dir);
  let cursor = path.parse(selected).root;
  for (const part of selected.slice(cursor.length).split(path.sep).filter(Boolean)) {
    check();
    cursor = path.join(cursor, part);
    const stat = await fs.lstat(cursor);
    check();
    if (stat.isSymbolicLink() || !stat.isDirectory() || !sameIdentity(stat, stat)) throw unsafe();
  }
  const root = await fs.realpath(selected);
  check();
  if (!samePath(root, selected)) throw unsafe();
  const stat = await fs.lstat(root);
  check();
  if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(stat, stat)) throw unsafe();
  return { selected, root, stat, check, parents: new Map() };
}
async function readBoundedFile(context, file, { maxBytes = 32 * 1024 * 1024 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw unsafe();
  const before = await checkedPath(context, file);
  const bytes = await readStablePdf(
    context,
    file,
    before,
    sourceFingerprint(file, before),
    maxBytes,
  );
  context.check?.();
  return {
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    identity: [before.dev, before.ino, before.size, before.mtimeMs, before.ctimeMs],
  };
}
module.exports = { createFolderScan, isContainedPath, createBoundedFileContext, readBoundedFile };
