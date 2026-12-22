const ids = require("./fs-identity.cjs");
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
const sameIdentity = ids.same;

async function step(context, operation) {
  context.check?.();
  const value = await operation();
  context.check?.();
  return value;
}
/** Asks for a path's location and details together; the caller still judges them in order. */
function look(context, location, target, stat) {
  const answer = Promise.all([
    step(context, () => stat(target)),
    step(context, () => fs.realpath(location)),
  ]);
  answer.catch(() => {}); // An earlier path may already have been refused.
  return answer;
}
async function judgeRoot(context, answer) {
  const [stat, real] = await answer;
  if (!samePath(real, context.root) || !sameIdentity(context.stat, stat)) throw unsafe();
}
const lookAtRoot = (context) => look(context, context.selected, context.root, ids.stat);
const checkRoot = (context) => judgeRoot(context, lookAtRoot(context));
async function checkedPath(context, file, directory = false) {
  if (!isContainedPath(context.root, file)) throw unsafe();
  const parts = path.relative(context.root, file).split(path.sep);
  // A network folder answers slowly, so every level is asked at once and judged from the root down.
  const rootAnswer = lookAtRoot(context);
  const levels = parts.map((_part, i) => {
    const current = path.join(context.root, ...parts.slice(0, i + 1));
    return { current, answer: look(context, current, current, ids.lstat) };
  });
  await judgeRoot(context, rootAnswer);
  let stat;
  for (const [i, { current, answer }] of levels.entries()) {
    let real;
    [stat, real] = await answer;
    if (stat.isSymbolicLink() || !samePath(current, real)) throw unsafe();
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
    context.check?.();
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
    const opened = await step(context, () => ids.handleStat(handle));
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
      fingerprint !== sourceFingerprint(file, await step(context, () => ids.handleStat(handle))) ||
      fingerprint !== sourceFingerprint(file, after)
    )
      throw unsafe();
    return data;
  } finally {
    await handle.close();
  }
}
/**
 * `linkSource` may accept a PDF that older records cannot place, after comparing its bytes
 * with the saved copy. Without it, such PDFs are reported as issues and never read.
 * A status with `unplacedReportId` is accepted, but that saved report still has no scanner,
 * so its PDF is handed over to be checked against this folder's scanner.
 */
async function createFolderScan(dir, sourceStatus, linkSource, priority, known) {
  const root = await fs.realpath(dir);
  const context = { selected: path.resolve(dir), root, stat: await ids.stat(root) };
  if (!context.stat.isDirectory() || !sameIdentity(context.stat, context.stat)) throw unsafe();
  const paths = [];
  await findPdfs(context, root, paths);
  if (priority) {
    for (const row of paths) row.rank = priority(row.file, path.relative(root, row.file));
    paths.sort((a, b) => a.rank - b.rank);
  }
  let index = 0;
  return {
    total: paths.length,
    async next() {
      const files = [],
        unreadableFiles = [],
        issues = [];
      let unchanged = 0,
        bytes = 0;
      // Overlap metadata only, within one batch. Watcher hits and new paths still
      // go first. Always recheck the current path before accepting a saved copy.
      const inspected = new Map();
      if (known && paths[index]?.rank === 2) {
        const batch = paths.slice(index, index + BATCH_FILES);
        for (let start = 0; start < batch.length; start += 4) {
          await Promise.all(batch.slice(start, start + 4).map(async row => {
            if (row.unsafe) return;
            try {
              const stat = await checkedPath(context, row.file);
              const fingerprint = sourceFingerprint(row.file, stat);
              inspected.set(row, { stat, fingerprint, changed: !known(row.file, fingerprint) });
            } catch (error) {
              inspected.set(row, { error });
            }
          }));
        }
        const changed = row => Number(Boolean(inspected.get(row)?.changed));
        batch.sort((a, b) => changed(b) - changed(a));
        paths.splice(index, batch.length, ...batch);
      }
      for (let count = 0; count < BATCH_FILES && index < paths.length; count++) {
        const candidate = paths[index],
          file = candidate.file,
          name = path.basename(file);
        const relativePath = path.relative(root, file);
        try {
          if (candidate.unsafe) throw unsafe();
          const info = inspected.get(candidate);
          if (info?.error) throw info.error;
          const before = info?.stat ?? await checkedPath(context, file);
          const fingerprint = info?.fingerprint ?? sourceFingerprint(file, before);
          let status = await sourceStatus(fingerprint),
            data;
          const unlinked =
            status?.state === "unverified" && status.reason === "source-binding-unverified";
          if (linkSource && (unlinked || (status !== true && status?.state === "unseen"))) {
            if (bytes && bytes + before.size > BATCH_BYTES) break;
            data = await readStablePdf(context, file, before, fingerprint);
            bytes += data.byteLength;
            status = (await linkSource(fingerprint, data, relativePath)) ?? status;
          }
          const accepted = status === true || status?.state === "verified";
          if (accepted && !status.unplacedReportId) {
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
            if (!data) {
              if (bytes && bytes + before.size > BATCH_BYTES) break;
              data = await readStablePdf(context, file, before, fingerprint);
              bytes += data.byteLength;
            }
            files.push({
              name,
              data,
              sourceKey: fingerprint,
              relativePath,
              ...(accepted ? { savedReportId: status.unplacedReportId } : {}),
            });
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
    const stat = await ids.lstat(cursor);
    check();
    if (stat.isSymbolicLink() || !stat.isDirectory() || !sameIdentity(stat, stat)) throw unsafe();
  }
  const root = await fs.realpath(selected);
  check();
  if (!samePath(root, selected)) throw unsafe();
  const stat = await ids.lstat(root);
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

// Read-only preview for a folder selected in the native dialog. No catalog or login access.
async function setupPreview(dir, check) {
  const context = await createBoundedFileContext(dir, { check });
  const paths = [];
  await findPdfs(context, context.root, paths);
  let index = 0;
  return async () => {
    const files = [];
    let bytes = 0;
    while (index < paths.length && files.length < BATCH_FILES && bytes < BATCH_BYTES) {
      const entry = paths[index++];
      if (entry.unsafe) throw unsafe();
      const { bytes: data } = await readBoundedFile(context, entry.file, { maxBytes: BATCH_BYTES });
      bytes += data.length;
      files.push(data);
    }
    await checkRoot(context);
    return { files, total: paths.length, done: index === paths.length };
  };
}
module.exports = { createFolderScan, isContainedPath, createBoundedFileContext, readBoundedFile, setupPreview };
