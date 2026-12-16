"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { createBoundedFileContext, readBoundedFile } = require("./folder-scan.cjs");
const LIMITS = Object.freeze({
  files: 4096,
  directories: 4096,
  depth: 32,
  reports: 1000,
  inbox: 1000,
  metadata: 8 * 1024 * 1024,
  payload: 32 * 1024 * 1024,
  total: 256 * 1024 * 1024,
  inboxMetadata: 64 * 1024,
  ack: 1024,
  admissionMs: 10000,
  sessionMs: 120000,
});
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const failure = (code, blockers) =>
  Object.assign(new Error(code), {
    code,
    ...(blockers ? { blockers: [...new Set(blockers)].slice(0, 64) } : {}),
  });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stamp = (stat) => {
  if (
    !Number.isSafeInteger(stat.dev) ||
    !Number.isSafeInteger(stat.ino) ||
    stat.ino <= 0 ||
    !Number.isSafeInteger(stat.size) ||
    stat.size < 0
  )
    throw failure("CAPTURE_IDENTITY");
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
};
/** Native-only, deliberately unconnected to IPC. All dependencies are trusted main-owned objects. */
function createPortableCapture({
  libraryRoot,
  settingsPath,
  barrier,
  catalog,
  inbox,
  assertAvailable,
  checkRequester,
  clock = () => performance.now(),
}) {
  if (
    ![libraryRoot, settingsPath, assertAvailable, checkRequester, clock].every(
      (v) => typeof v === "function",
    ) ||
    !barrier?.reserve ||
    !catalog?.strictInventory ||
    !inbox?.strictInventory
  )
    throw failure("CAPTURE_DEPENDENCY");
  let active,
    epoch = 0,
    finished,
    finishedTimer;
  function terminal(s, code = "CAPTURE_CANCELLED", blockers) {
    if (s.terminal) return;
    s.terminal = true;
    s.code = code;
    s.controller.abort();
    s.reject(failure(code, blockers));
    clearTimeout(s.timer);
    clearTimeout(s.admissionTimer);
    cleanup(s);
  }
  function guard(s) {
    if (active !== s || s.terminal) throw failure(s.code ?? "CAPTURE_EXPIRED");
    if (clock() - s.started >= LIMITS.sessionMs || clock() < s.started) {
      terminal(s, "CAPTURE_TIMEOUT");
      throw failure(s.code);
    }
    try {
      checkRequester(s.requester);
    } catch {
      terminal(s, "CAPTURE_REQUESTER");
      throw failure(s.code);
    }
  }
  function cleanup(s) {
    if (!s.terminal || s.busy) return;
    clearTimeout(s.timer);
    clearTimeout(s.admissionTimer);
    s.reservation?.release();
    s.reservation = undefined;
    s.members?.clear();
    s.inventory = undefined;
    if (active === s) active = undefined;
  }
  function operation(s, action) {
    if (s.busy) return Promise.reject(failure("CAPTURE_READ_BUSY"));
    s.busy = true;
    const work = Promise.resolve()
      .then(action)
      .catch((error) => {
        terminal(
          s,
          error?.code?.startsWith("CAPTURE_") ? error.code : "CAPTURE_UNVERIFIABLE",
          error?.blockers,
        );
        throw error?.code?.startsWith("CAPTURE_") ? error : failure(s.code);
      })
      .finally(() => {
        s.busy = false;
        cleanup(s);
      });
    s.work = work;
    // A deadline may reject the caller, but ownership is retained until work's
    // real finally closes handles and releases the reservation, not the race.
    return Promise.race([work, s.cancelled]);
  }
  function session(requester, token, expectedEpoch) {
    const s = active;
    if (!s || s.requester !== requester || s.token !== token || s.epoch !== expectedEpoch)
      throw failure("CAPTURE_TOKEN");
    guard(s);
    return s;
  }
  async function settings(s) {
    guard(s);
    const file = settingsPath(),
      parent = path.dirname(file);
    let context;
    try {
      context = await createBoundedFileContext(parent, { check: () => guard(s) });
    } catch (error) {
      guard(s);
      if (error.code === "ENOENT") return null;
      throw error;
    }
    guard(s);
    try {
      const before = await fs.lstat(file);
      guard(s);
      if (!before.isFile() || before.isSymbolicLink()) throw failure("CAPTURE_SETTINGS_UNSAFE");
    } catch (error) {
      guard(s);
      if (error.code === "ENOENT") return null;
      throw error;
    }
    const result = await readBoundedFile(context, file, { maxBytes: LIMITS.metadata });
    guard(s);
    const schema = await import("./unit-schema.mjs");
    guard(s);
    const parsed = schema.fromSettingsJson(result.bytes.toString("utf8"));
    return {
      text: result.bytes.toString("utf8"),
      sha256: result.sha256,
      identity: result.identity,
      byteLength: result.bytes.length,
      roots: parsed.units.map((u) => u.archiveRoot),
    };
  }
  async function inventory(s) {
    guard(s);
    await assertAvailable();
    guard(s);
    const config = await settings(s);
    guard(s);
    const root = path.resolve(libraryRoot());
    let context, rootStat;
    try {
      context = await createBoundedFileContext(root, { check: () => guard(s) });
      rootStat = context.stat;
    } catch (error) {
      guard(s);
      if (error.code !== "ENOENT") throw error;
    }
    guard(s);
    const files = [],
      directories = [],
      blockers = [],
      names = new Set();
    let metadataBytes = config?.byteLength ?? 0,
      payloadBytes = 0;
    const schema = await import("./portable-snapshot-schema.mjs");
    guard(s);
    if (rootStat) {
      async function walk(dir, depth) {
        if (depth > LIMITS.depth || directories.length >= LIMITS.directories)
          throw failure("CAPTURE_DIRECTORY_LIMIT");
        guard(s);
        const before = await fs.lstat(dir);
        guard(s);
        if (
          !before.isDirectory() ||
          before.isSymbolicLink() ||
          before.dev !== context.stat.dev ||
          path.relative(dir, await fs.realpath(dir))
        )
          throw failure("CAPTURE_DIRECTORY_UNSAFE");
        guard(s);
        directories.push({
          name: path.relative(root, dir).split(path.sep).join("/"),
          identity: stamp(before),
        });
        const handle = await fs.opendir(dir);
        try {
          guard(s);
          for (;;) {
            const entry = await handle.read();
            guard(s);
            if (!entry) break;
            const file = path.join(dir, entry.name),
              nativeRelative = path.relative(root, file),
              name = nativeRelative.split(path.sep).join("/");
            if (name.length > 4096 || names.has(name.toLowerCase()))
              throw failure("CAPTURE_PATH_COLLISION");
            names.add(name.toLowerCase());
            if (names.size > LIMITS.files + LIMITS.directories)
              throw failure("CAPTURE_ENTRY_LIMIT");
            if (entry.isSymbolicLink()) throw failure("CAPTURE_FILE_UNSAFE");
            if (entry.isDirectory()) {
              await walk(file, depth + 1);
              guard(s);
              continue;
            }
            if (files.length >= LIMITS.files) throw failure("CAPTURE_FILE_LIMIT");
            const kind = name.startsWith(".catalog/")
              ? "catalog-metadata"
              : name.startsWith("Review Inbox/.recovery-acks/")
                ? "inbox-ack"
                : name.startsWith("Review Inbox/") && name.endsWith(".json")
                  ? "inbox-metadata"
                  : name.startsWith("Review Inbox/") && name.endsWith(".pdf")
                    ? "inbox-pdf"
                    : name.toLowerCase().endsWith(".pdf")
                      ? "report-pdf"
                      : "unknown";
            const isMetadata = kind.endsWith("metadata") || kind === "inbox-ack";
            const maxBytes =
              kind === "inbox-metadata"
                ? LIMITS.inboxMetadata
                : kind === "inbox-ack"
                  ? LIMITS.ack
                  : isMetadata
                    ? LIMITS.metadata
                    : LIMITS.payload;
            const stat = await fs.lstat(file);
            guard(s);
            if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > maxBytes)
              throw failure("CAPTURE_FILE_LIMIT");
            if (isMetadata) metadataBytes += stat.size;
            else payloadBytes += stat.size;
            if (metadataBytes > LIMITS.metadata || payloadBytes > LIMITS.total)
              throw failure("CAPTURE_TOTAL_LIMIT");
            const remaining = isMetadata
              ? LIMITS.metadata - (metadataBytes - stat.size)
              : LIMITS.total - (payloadBytes - stat.size);
            const read = await readBoundedFile(context, file, {
              maxBytes: Math.min(maxBytes, remaining),
            });
            guard(s);
            if (!same(read.identity, stamp(stat))) throw failure("CAPTURE_MEMBER_CHANGED");
            if (isMetadata) schema.boundedSnapshotJson(read.bytes.toString("utf8"), maxBytes);
            files.push({
              file,
              nativeRelative,
              name,
              kind,
              byteLength: read.bytes.length,
              sha256: read.sha256,
              identity: read.identity,
              ...(isMetadata ? { bytes: read.bytes } : {}),
            });
            if (kind === "unknown") blockers.push("unaccounted-library-member");
          }
        } finally {
          await handle.close();
        }
        guard(s);
        const after = await fs.lstat(dir);
        guard(s);
        if (!same(stamp(before), stamp(after))) throw failure("CAPTURE_DIRECTORY_CHANGED");
      }
      await walk(root, 0);
      guard(s);
    }
    files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    directories.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const catalogFiles = files.filter((f) => f.name.startsWith(".catalog/"));
    if (catalogFiles.length > LIMITS.reports) throw failure("CAPTURE_REPORT_LIMIT");
    const records = catalog.strictInventory(
      catalogFiles.map((f) => ({ ...f, name: f.name.slice(9) })),
    );
    guard(s);
    blockers.push(...records.blockers);
    const accounted = new Set(catalogFiles.map((f) => f.name));
    for (const item of records.entries) {
      // An exact current native relative path may identify an inventoried file.
      // Absolute/foreign historical hints are never converted into authority.
      const relative = item.record.path;
      const member =
        typeof relative === "string" &&
        !path.isAbsolute(relative) &&
        !relative.split(/[\\/]/).includes("..")
          ? files.find((f) => f.nativeRelative === relative && f.kind === "report-pdf")
          : undefined;
      if (!member) blockers.push("catalog-payload-unresolved");
      else {
        accounted.add(member.name);
        if (
          member.sha256 !== item.record.digest ||
          (Object.hasOwn(item.record.report, "contentDigest") &&
            item.record.report.contentDigest !== member.sha256)
        )
          blockers.push("catalog-payload-mismatch");
        item.memberName = member.name;
      }
    }
    const inboxFiles = files.filter((f) => f.name.startsWith("Review Inbox/"));
    const inboxResult = await inbox.strictInventory(
      inboxFiles.map((f) => ({ ...f, name: f.name.slice(13) })),
      async (f) => {
        const bytes = await readBoundedFile(context, f.file, { maxBytes: LIMITS.payload });
        guard(s);
        if (bytes.sha256 !== f.sha256 || bytes.bytes.length !== f.byteLength)
          throw failure("CAPTURE_MEMBER_CHANGED");
        return bytes.bytes;
      },
    );
    guard(s);
    blockers.push(...inboxResult.blockers);
    for (const f of inboxFiles) accounted.add(f.name);
    for (const f of files) if (!accounted.has(f.name)) blockers.push("unindexed-library-member");
    // Unknown empty directories are accounted explicitly and block adoption.
    for (const d of directories) {
      if (
        d.name.startsWith(".catalog/") ||
        (d.name.startsWith("Review Inbox/") && d.name !== "Review Inbox/.recovery-acks")
      )
        blockers.push("unaccounted-metadata-directory");
      if (
        d.name &&
        d.name !== ".catalog" &&
        d.name !== "Review Inbox" &&
        d.name !== "Review Inbox/.recovery-acks" &&
        ((!files.some((f) => accounted.has(f.name) && f.name.startsWith(d.name + "/")) &&
          !(config?.roots ?? []).some((r) => d.name === r || d.name.startsWith(r + "/"))) ||
          d.name.split("/").some((p) => p.startsWith(".")))
      )
        blockers.push("unaccounted-library-directory");
    }
    const seal = {
      root: rootStat ? stamp(rootStat) : null,
      settings: config,
      files: files.map(({ name, kind, byteLength, sha256, identity }) => ({
        name,
        kind,
        byteLength,
        sha256,
        identity,
      })),
      directories,
    };
    return {
      files,
      context,
      seal,
      digest: hash(JSON.stringify(seal)),
      catalog: records.entries,
      inbox: inboxResult.entries,
      acknowledgements: inboxResult.acknowledgements,
      blockers,
    };
  }
  return {
    async beginCapture(requester) {
      if (active) throw failure("CAPTURE_BUSY");
      checkRequester(requester);
      if (epoch === Number.MAX_SAFE_INTEGER) throw failure("CAPTURE_EPOCH_LIMIT");
      const s = {
        requester,
        epoch: ++epoch,
        token: randomBytes(32).toString("hex"),
        started: clock(),
        controller: new AbortController(),
        terminal: false,
        busy: false,
      };
      s.cancelled = new Promise((_, reject) => {
        s.reject = reject;
      });
      s.cancelled.catch(() => {});
      active = s;
      s.timer = setTimeout(() => terminal(s, "CAPTURE_TIMEOUT"), LIMITS.sessionMs);
      s.timer.unref?.();
      s.admissionTimer = setTimeout(
        () => terminal(s, "CAPTURE_ADMISSION_TIMEOUT"),
        LIMITS.admissionMs,
      );
      s.admissionTimer.unref?.();
      return operation(s, async () => {
        s.reservation = await barrier.reserve();
        guard(s);
        clearTimeout(s.admissionTimer);
        s.generation = barrier.generation;
        s.inventory = await inventory(s);
        guard(s);
        if (s.inventory.blockers.length)
          throw failure("CAPTURE_INVENTORY_BLOCKED", s.inventory.blockers);
        s.members = new Map(s.inventory.files.map((f) => [randomBytes(24).toString("hex"), f]));
        s.read = new Set();
        return {
          token: s.token,
          epoch: s.epoch,
          inventoryDigest: s.inventory.digest,
          settingsPresent: s.inventory.seal.settings !== null,
          members: [...s.members].map(([id, f]) => ({
            id,
            name: f.name,
            kind: f.kind,
            byteLength: f.byteLength,
            sha256: f.sha256,
          })),
          catalog: structuredClone(s.inventory.catalog),
          inbox: structuredClone(s.inventory.inbox),
          acknowledgements: structuredClone(s.inventory.acknowledgements),
          nativeVerified: false,
          backupComplete: false,
        };
      });
    },
    async readCaptureMember(requester, token, expectedEpoch, id) {
      const s = session(requester, token, expectedEpoch);
      if (s.busy) throw failure("CAPTURE_READ_BUSY");
      const member = s.members?.get(id);
      if (!member || s.read.has(id)) throw failure("CAPTURE_MEMBER");
      return operation(s, async () => {
        const read = await readBoundedFile(s.inventory.context, member.file, {
          maxBytes:
            member.kind === "inbox-ack"
              ? LIMITS.ack
              : member.kind === "inbox-metadata"
                ? LIMITS.inboxMetadata
                : member.kind === "catalog-metadata"
                  ? LIMITS.metadata
                  : LIMITS.payload,
        });
        guard(s);
        if (
          read.sha256 !== member.sha256 ||
          read.bytes.length !== member.byteLength ||
          !same(read.identity, member.identity)
        )
          throw failure("CAPTURE_MEMBER_CHANGED");
        s.read.add(id);
        return {
          id,
          byteLength: read.bytes.length,
          sha256: read.sha256,
          bytes: new Uint8Array(read.bytes),
        };
      });
    },
    async finishCapture(requester, token, expectedEpoch, digest) {
      if (
        finished?.requester === requester &&
        finished.token === token &&
        finished.epoch === expectedEpoch
      ) {
        checkRequester(requester);
        return { alreadyFinished: true, nativeVerified: true, backupComplete: false };
      }
      const s = session(requester, token, expectedEpoch);
      if (s.busy) throw failure("CAPTURE_READ_BUSY");
      if (digest !== s.inventory.digest || s.read.size !== s.members.size)
        throw failure("CAPTURE_INCOMPLETE");
      return operation(s, async () => {
        if (barrier.generation !== s.generation) throw failure("CAPTURE_GENERATION_CHANGED");
        const final = await inventory(s);
        guard(s);
        if (
          final.blockers.length ||
          final.digest !== s.inventory.digest ||
          barrier.generation !== s.generation
        )
          throw failure("CAPTURE_FINAL_CHANGED");
        // This synchronous comparison is the last consistency check: no await
        // may separate the current loaded cache check from success installation.
        const cache = catalog.strictInventory(
          final.files
            .filter((file) => file.name.startsWith(".catalog/"))
            .map((file) => ({ name: file.name.slice(9), bytes: file.bytes })),
        );
        if (cache.blockers.length) throw failure("CAPTURE_INVENTORY_BLOCKED", cache.blockers);
        finished = { requester, token, epoch: expectedEpoch };
        clearTimeout(finishedTimer);
        finishedTimer = setTimeout(() => {
          finished = undefined;
        }, LIMITS.sessionMs);
        finishedTimer.unref?.();
        s.terminal = true;
        clearTimeout(s.timer);
        return {
          alreadyFinished: false,
          nativeVerified: true,
          backupComplete: false,
          inventoryDigest: digest,
        };
      });
    },
    async cancelCapture(requester, token, expectedEpoch) {
      const s = active;
      if (!s || s.requester !== requester || s.token !== token || s.epoch !== expectedEpoch)
        throw failure("CAPTURE_TOKEN");
      terminal(s);
      await s.work?.catch(() => {});
      cleanup(s);
      return { cancelled: true };
    },
    async revokeRequester(requester) {
      if (finished?.requester === requester) finished = undefined;
      const s = active;
      if (!s || s.requester !== requester) return;
      terminal(s, "CAPTURE_REQUESTER");
      await s.work?.catch(() => {});
      cleanup(s);
    },
    async shutdown() {
      finished = undefined;
      clearTimeout(finishedTimer);
      const s = active;
      if (!s) return;
      terminal(s, "CAPTURE_SHUTDOWN");
      await s.work?.catch(() => {});
      cleanup(s);
    },
  };
}
module.exports = { createPortableCapture, LIMITS };
