const fsIdentity = require("./fs-identity.cjs");
const fs = require("node:fs"),
  path = require("node:path");
const { createHash } = require("node:crypto");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const hex = /^[a-f0-9]{64}$/;
// Covers the escaped 4096-character relative path and 512-character name with
// ample schema overhead. Acknowledgements contain only fixed-size IDs/tokens.
const JSON_LIMITS = { metadata: 64 * 1024, ack: 1024 };
const codes = new Set([
  "scanner-unrecognized",
  "invalid-report-date",
  "pdf-password-required",
  "invalid-pdf",
  "pdf-read-failed",
]);
const identity = fsIdentity.valid;
const same = fsIdentity.same;
const object = (v) => v && typeof v === "object" && !Array.isArray(v);
function validBinding(b) {
  if (b === undefined) return true;
  if (
    !object(b) ||
    Object.keys(b).some(
      (k) => !["sourceId", "unitId", "bindingRevision", "relativePath"].includes(k),
    )
  )
    return false;
  for (const k of ["sourceId", "unitId"])
    if (
      b[k] !== undefined &&
      (typeof b[k] !== "string" ||
        !new RegExp(
          "^" +
            (k === "sourceId" ? "source" : "unit") +
            "-(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$",
        ).test(b[k]))
    )
      return false;
  if (
    b.bindingRevision !== undefined &&
    (!Number.isSafeInteger(b.bindingRevision) || b.bindingRevision < 1)
  )
    return false;
  if (b.sourceId && (!b.unitId || !b.bindingRevision)) return false;
  return (
    b.relativePath === undefined ||
    (typeof b.relativePath === "string" &&
      b.relativePath.length <= 4096 &&
      !/[\x00-\x1f]/.test(b.relativePath) &&
      !/^(?:[\\/]|[a-z]:)/i.test(b.relativePath) &&
      !b.relativePath.split(/[\\/]/).includes(".."))
  );
}
function validEntry(v, id) {
  return (
    object(v) &&
    Object.keys(v).every((k) =>
      ["id", "fileName", "code", "at", "archived", "reviewed", "binding"].includes(k),
    ) &&
    v.id === id &&
    typeof v.fileName === "string" &&
    v.fileName.length > 0 &&
    v.fileName.length <= 512 &&
    !/[\\/\x00-\x1f]/.test(v.fileName) &&
    codes.has(v.code) &&
    v.archived === true &&
    (v.reviewed === undefined || typeof v.reviewed === "boolean") &&
    validBinding(v.binding) &&
    typeof v.at === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v.at) &&
    Number.isFinite(Date.parse(v.at)) &&
    new Date(v.at).toISOString().replace(".000Z", "Z") === v.at.replace(".000Z", "Z")
  );
}
/** `isSaved(digest)` says whether the QA Library holds a report read from exactly these bytes. */
function createInboxStore(rootPath, guard = () => {}, isSaved = () => false) {
  function context() {
    const root = rootPath();
    let stat;
    try {
      stat = fsIdentity.lstatSync(root);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink() || !identity(stat))
      throw Error("Inbox root cannot be verified");
    guard(root);
    return { root, canonical: fs.realpathSync(root), stat };
  }
  function check(ctx) {
    const stat = fsIdentity.lstatSync(ctx.root);
    if (
      stat.isSymbolicLink() ||
      !same(ctx.stat, stat) ||
      path.relative(ctx.canonical, fs.realpathSync(ctx.root))
    )
      throw Error("Inbox root changed");
    guard(ctx.root);
  }
  function artifact(ctx, name, kind = "unknown") {
    let stat;
    try {
      check(ctx);
      const file = path.join(ctx.root, name),
        relative = path.relative(ctx.root, file);
      if (
        !relative ||
        relative === ".." ||
        relative.startsWith(".." + path.sep) ||
        path.isAbsolute(relative)
      )
        throw Error("Unsafe artifact");
      let cursor = ctx.root;
      const parts = relative.split(path.sep);
      for (let i = 0; i < parts.length; i++) {
        cursor = path.join(cursor, parts[i]);
        const parent = fsIdentity.lstatSync(cursor);
        if (i === parts.length - 1) stat = parent;
        if (parent.isSymbolicLink() || path.relative(cursor, fs.realpathSync(cursor)))
          throw Error("Unsafe artifact");
        if (i < parts.length - 1 && !parent.isDirectory()) throw Error("Unsafe artifact");
      }
      stat = fsIdentity.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || !identity(stat)) throw Error("Unsafe artifact");
      const limit = JSON_LIMITS[kind];
      if (kind !== "pdf" && (!limit || stat.size > limit))
        throw Error("Artifact exceeds bounded verification policy");
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const opened = fsIdentity.fstatSync(fd);
        if (!same(stat, opened) || opened.nlink !== 1) throw Error("Unsafe artifact");
        check(ctx);
        const current = fsIdentity.lstatSync(file);
        if (current.isSymbolicLink() || !same(opened, current)) throw Error("Unsafe artifact");
        let bytes;
        if (limit) {
          if (opened.size > limit) throw Error("Artifact grew beyond verification policy");
          const buffer = Buffer.alloc(limit + 1);
          let length = 0;
          while (length < buffer.length) {
            const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
            if (!count) break;
            length += count;
          }
          if (length > limit) throw Error("Artifact grew beyond verification policy");
          bytes = buffer.subarray(0, length);
        } else bytes = fs.readFileSync(fd);
        const after = fsIdentity.fstatSync(fd),
          last = fsIdentity.lstatSync(file);
        check(ctx);
        if (
          !same(opened, last) ||
          last.isSymbolicLink() ||
          after.size !== stat.size ||
          after.mtimeMs !== stat.mtimeMs ||
          after.ctimeMs !== stat.ctimeMs
        )
          throw Error("Artifact changed");
        return { safe: true, present: true, bytes, stamp: hash(bytes), stat: after };
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (error.code === "ENOENT")
        return { safe: true, present: false, missing: true, stamp: "missing" };
      return {
        safe: false,
        present: Boolean(stat),
        stamp: hash(
          JSON.stringify([
            "unverifiable",
            stat?.dev,
            stat?.ino,
            stat?.size,
            stat?.mtimeMs,
            stat?.ctimeMs,
          ]),
        ),
      };
    }
  }
  function warning(id, reason, artifacts, trusted) {
    const token = hash(JSON.stringify(artifacts.map((a) => a.stamp)));
    return {
      id,
      fileName: trusted?.fileName ?? "Inbox recovery required",
      code: "inbox-recovery",
      at: trusted?.at ?? "",
      archived: false,
      ...(trusted?.binding ? { binding: trusted.binding } : {}),
      inboxToken: token,
      recovery: {
        reason,
        token,
        artifacts: artifacts.filter((a) => a.present).length,
        canAcknowledge: artifacts.every((a) => a.safe),
      },
    };
  }
  function ackPath(id, token) {
    return path.join(".recovery-acks", hash(JSON.stringify([id, token])) + ".json");
  }
  function pendingAbsent(ctx, relative) {
    try {
      check(ctx);
      fsIdentity.lstatSync(path.join(ctx.root, relative + ".pending"));
      return false;
    } catch (error) {
      if (error.code !== "ENOENT") return false;
      try { check(ctx); return true; } catch { return false; }
    }
  }
  function acknowledged(ctx, entry) {
    const relative = ackPath(entry.id, entry.inboxToken);
    if (!pendingAbsent(ctx, relative)) return false;
    const a = artifact(ctx, ackPath(entry.id, entry.inboxToken), "ack");
    if (!a.safe || !a.bytes) return false;
    try {
      const v = JSON.parse(a.bytes);
      return (
        v.version === 1 &&
        v.id === entry.id &&
        v.token === entry.inboxToken &&
        v.acknowledged === true &&
        Object.keys(v).length === 4 &&
        pendingAbsent(ctx, relative)
      );
    } catch {
      return false;
    }
  }
  /** One stored PDF and its description, or a recovery warning when they cannot be trusted. */
  function inspect(ctx, id) {
    const metadata = artifact(ctx, id + ".json", "metadata"),
      pdf = artifact(ctx, id + ".pdf", "pdf");
    let entry;
    try {
      if (metadata.safe && metadata.bytes) entry = JSON.parse(metadata.bytes);
    } catch {}
    const trusted = validEntry(entry, id) ? entry : undefined;
    if (!trusted) return { entry: warning(id, "metadata-unreadable", [metadata, pdf]) };
    if (!pdf.safe || !pdf.bytes?.length)
      return { entry: warning(id, "pdf-unavailable", [metadata, pdf], trusted) };
    const digest = hash(pdf.bytes),
      scoped = createHash("sha256")
        .update(
          JSON.stringify([
            trusted.binding?.sourceId ?? null,
            trusted.binding?.unitId ?? null,
            trusted.binding?.bindingRevision ?? null,
          ]),
        )
        .update(pdf.bytes)
        .digest("hex");
    if (id !== digest && id !== scoped)
      return { entry: warning(id, "pdf-inconsistent", [metadata, pdf], trusted) };
    return {
      entry: { ...trusted, inboxToken: hash(JSON.stringify([metadata.stamp, pdf.stamp])) },
      reviewed: trusted.reviewed === true,
      digest,
    };
  }
  function collect() {
    let ctx;
    try {
      ctx = context();
      if (!ctx) return { ctx: null, items: [] };
      check(ctx);
    } catch {
      return {
        ctx: null,
        items: [
          {
            entry: warning("recovery-" + hash("root"), "root-unavailable", [
              { safe: false, stamp: "root-unavailable" },
            ]),
          },
        ],
      };
    }
    let names;
    try {
      names = fs.readdirSync(ctx.root);
    } catch {
      return {
        ctx: null,
        items: [
          {
            entry: warning("recovery-" + hash("root"), "root-unavailable", [
              { safe: false, stamp: "root-unavailable" },
            ]),
          },
        ],
      };
    }
    const ids = new Set(),
      items = [];
    for (const name of names) {
      const m = /^([a-f0-9]{64})\.(?:json|pdf)$/.exec(name);
      if (m) ids.add(m[1]);
      else if (name !== ".recovery-acks")
        items.push({
          entry: warning("recovery-" + hash(name), "orphan-artifact", [artifact(ctx, name)]),
        });
    }
    for (const id of ids) items.push(inspect(ctx, id));
    if (names.includes(".recovery-acks")) {
      const dir = path.join(ctx.root, ".recovery-acks");
      try {
        const stat = fsIdentity.lstatSync(dir);
        if (
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          path.relative(path.join(ctx.canonical, ".recovery-acks"), fs.realpathSync(dir))
        )
          throw Error("Unsafe acknowledgement store");
        for (const name of fs.readdirSync(dir)) {
          const a = artifact(
            ctx,
            path.join(".recovery-acks", name),
            /^[a-f0-9]{64}\.json$/.test(name) ? "ack" : "unknown",
          );
          let valid = false;
          try {
            const v = JSON.parse(a.bytes);
            valid =
              a.safe &&
              hex.test(name.slice(0, -5)) &&
              name.endsWith(".json") &&
              v.version === 1 &&
              v.acknowledged === true &&
              typeof v.id === "string" &&
              hex.test(v.token) &&
              path.basename(ackPath(v.id, v.token)) === name;
          } catch {}
          if (!valid)
            items.push({
              entry: warning("recovery-" + hash("ack:" + name), "acknowledgement-unreadable", [a]),
            });
        }
      } catch {
        items.push({
          entry: warning("recovery-" + hash("ack-store"), "acknowledgement-unreadable", [
            { safe: false, stamp: "ack-store" },
          ]),
        });
      }
    }
    return { ctx, items };
  }
  /** A PDF that could not be read at first is settled once the library holds a report from it. */
  function list() {
    const { ctx, items } = collect();
    return items
      .filter((i) => !i.reviewed && (!ctx || !acknowledged(ctx, i.entry)))
      .filter((i) => !i.digest || !isSaved(i.digest))
      .map((i) => i.entry);
  }
  /** Which of these stored PDFs are verified and in the library. One it cannot check is left out. */
  async function settled(ids) {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !hex.test(id)))
      throw Error("Invalid Inbox entries");
    const found = [];
    let ctx;
    try {
      ctx = context();
    } catch {}
    if (!ctx) return found;
    for (const id of ids) {
      const { digest } = inspect(ctx, id);
      if (digest && isSaved(digest)) found.push(id);
      // Reading every stored PDF in one go would freeze the window.
      await new Promise((resolve) => setImmediate(resolve));
    }
    return found;
  }
  function exclusive(ctx, file, data, keepOpen = false) {
    const fd = fs.openSync(file, "wx", 0o600);
    let retained = false;
    try {
      check(ctx);
      const stat = fsIdentity.lstatSync(file),
        opened = fsIdentity.fstatSync(fd);
      if (
        stat.isSymbolicLink() ||
        !same(stat, opened) ||
        opened.nlink !== 1 ||
        path.relative(
          path.resolve(ctx.canonical, path.relative(ctx.root, file)),
          fs.realpathSync(file),
        )
      )
        throw Error("Write target could not be verified");
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
      check(ctx);
      retained = keepOpen;
      return fd;
    } finally {
      if (!retained) fs.closeSync(fd);
    }
  }
  function save(name, code, data, binding = {}) {
    if (typeof name !== "string" || !codes.has(code) || !validBinding(binding))
      throw Error("Invalid failed import");
    const bytes = Buffer.from(data);
    if (!bytes.length) return null;
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          binding.sourceId ?? null,
          binding.unitId ?? null,
          binding.bindingRevision ?? null,
        ]),
      )
      .update(bytes)
      .digest("hex");
    fs.mkdirSync(rootPath(), { recursive: true });
    let ctx;
    try {
      ctx = context();
    } catch {}
    if (!ctx) throw Error("Review Inbox needs recovery; no existing files replaced");
    // Only this PDF is checked. Checking every stored PDF made each new one slower than the last.
    const stored = [".json", ".pdf"].some((ext) => {
      try {
        return Boolean(fsIdentity.lstatSync(path.join(ctx.root, id + ext)));
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    });
    if (stored) {
      const existing = inspect(ctx, id);
      return existing.entry.recovery
        ? existing.entry
        : existing.reviewed || acknowledged(ctx, existing.entry)
          ? null
          : existing.entry;
    }
    const fileName = name.split(/[\\/]/).at(-1),
      entry = {
        id,
        binding: { ...binding },
        fileName,
        code,
        at: new Date().toISOString(),
        archived: true,
      };
    if (!validEntry(entry, id)) throw Error("Invalid failed import metadata");
    const metadata = JSON.stringify(entry);
    if (Buffer.byteLength(metadata) > JSON_LIMITS.metadata)
      throw Error("Failed import metadata exceeds verification policy");
    check(ctx);
    exclusive(ctx, path.join(ctx.root, id + ".pdf"), bytes);
    check(ctx);
    exclusive(ctx, path.join(ctx.root, id + ".json"), metadata);
    return inspect(ctx, id).entry;
  }
  function review(id, token) {
    if (typeof id !== "string" || !/^(?:recovery-)?[a-f0-9]{64}$/.test(id))
      throw Error("Invalid Inbox acknowledgement");
    const { ctx, items } = collect(),
      item = items.find((i) => i.entry.id === id);
    if (!ctx || !item) throw Error("Inbox recovery state is unavailable");
    const entry = item.entry;
    if (entry.recovery && (!token || !entry.recovery.canAcknowledge))
      throw Error("This damaged artifact cannot be safely acknowledged");
    if (token !== undefined && token !== entry.inboxToken)
      throw Error("Inbox artifacts changed; reload before acknowledgement");
    if (item.reviewed || acknowledged(ctx, entry)) return;
    const directory = path.join(ctx.root, ".recovery-acks");
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
    const stat = fsIdentity.lstatSync(directory);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      path.relative(path.join(ctx.canonical, ".recovery-acks"), fs.realpathSync(directory))
    )
      throw Error("Acknowledgement storage is unsafe");
    const relative = ackPath(id, entry.inboxToken),
      target = path.join(ctx.root, relative),
      pending = target + ".pending",
      data = JSON.stringify({ version: 1, id, token: entry.inboxToken, acknowledged: true });
    if (Buffer.byteLength(data) > JSON_LIMITS.ack)
      throw Error("Acknowledgement exceeds verification policy");
    // Reserve the commit barrier before creating a readable v1 candidate. It is
    // deterministic so all readers refuse the candidate until the barrier is gone.
    // Existing pending/candidate files are never adopted, truncated or cleaned up.
    if (fs.existsSync(target) || !pendingAbsent(ctx, relative))
      throw Error("Existing acknowledgement needs recovery");
    const pendingFd = exclusive(ctx, pending, data, true);
    let targetFd, committed = false;
    try {
      const pendingStat = fsIdentity.fstatSync(pendingFd);
      const directoryStat = fsIdentity.lstatSync(directory);
      const verify = () => {
        check(ctx);
        const currentDirectory = fsIdentity.lstatSync(directory),
          currentPending = fsIdentity.lstatSync(pending);
        if (currentDirectory.isSymbolicLink() || !same(stat, currentDirectory) ||
            !same(directoryStat, currentDirectory) ||
            path.relative(path.join(ctx.canonical, ".recovery-acks"), fs.realpathSync(directory)) ||
            currentPending.isSymbolicLink() || currentPending.nlink !== 1 ||
            !same(pendingStat, currentPending) || currentPending.size !== pendingStat.size ||
            currentPending.mtimeMs !== pendingStat.mtimeMs || currentPending.ctimeMs !== pendingStat.ctimeMs)
          throw Error("Acknowledgement reservation changed");
      };
      verify();
      // O_EXCL inside exclusive() is the destination race guard, not existsSync.
      targetFd = exclusive(ctx, target, data, true);
      const targetStat = fsIdentity.fstatSync(targetFd);
      const candidate = artifact(ctx, relative, "ack"),
        staged = artifact(ctx, relative + ".pending", "ack");
      if (!candidate.safe || !candidate.bytes?.equals(Buffer.from(data)) ||
          !staged.safe || !staged.bytes?.equals(Buffer.from(data)))
        throw Error("Acknowledgement publication could not be verified");
      const latest = collect().items.find((i) => i.entry.id === id);
      if (!latest || latest.entry.inboxToken !== entry.inboxToken)
        throw Error("Inbox artifacts changed; acknowledgement not published");
      verify();
      const published = fsIdentity.lstatSync(target);
      if (published.isSymbolicLink() || published.nlink !== 1 || !same(targetStat, published) ||
          published.size !== candidate.stat.size || published.mtimeMs !== candidate.stat.mtimeMs ||
          published.ctimeMs !== candidate.stat.ctimeMs)
        throw Error("Acknowledgement publication identity changed");
      // Commit: until this atomic unlink succeeds, even a complete candidate
      // remains unacknowledged. No later verification or cleanup may report failure.
      fs.unlinkSync(pending);
      committed = true;
    } finally {
      let closeError;
      for (const fd of [targetFd, pendingFd]) {
        if (fd === undefined) continue;
        try { fs.closeSync(fd); } catch (error) { closeError ??= error; }
      }
      if (!committed && closeError) throw closeError;
    }
  }

  function open(id) {
    const { ctx, items } = collect(),
      item = items.find((i) => i.entry.id === id);
    if (!ctx || !item || item.entry.recovery) throw Error("No verified Inbox PDF is available");
    const file = artifact(ctx, id + ".pdf", "pdf");
    if (!file.safe || !file.bytes) throw Error("No verified Inbox PDF is available");
    return file.bytes;
  }
  /** Full native inventory, including hidden reviewed/acknowledged entries.
   * readPdf uses the capture reader; never collect()/artifact()'s legacy PDF read. */
  async function strictInventory(artifacts, readPdf) {
    const blockers = [],
      entries = [],
      acknowledgements = [],
      files = new Map(artifacts.map((a) => [a.name, a]));
    const ids = new Set();
    for (const a of artifacts) {
      const match = /^([a-f0-9]{64})\.(json|pdf)$/.exec(a.name);
      if (match) ids.add(match[1]);
      else if (!/^\.recovery-acks\/[a-f0-9]{64}\.json$/.test(a.name))
        blockers.push("inbox-unknown-member");
    }
    if (ids.size > 1000) throw Error("CAPTURE_ENTRY_LIMIT");
    for (const id of ids) {
      const metadata = files.get(id + ".json"),
        pdf = files.get(id + ".pdf");
      if (!metadata || !pdf || !pdf.byteLength) {
        blockers.push("inbox-partial");
        continue;
      }
      let entry;
      try {
        entry = JSON.parse(metadata.bytes);
      } catch {
        blockers.push("inbox-damaged");
        continue;
      }
      if (!validEntry(entry, id)) {
        blockers.push("inbox-unsupported-metadata");
        continue;
      }
      const bytes = await readPdf(pdf);
      const scoped = createHash("sha256")
        .update(
          JSON.stringify([
            entry.binding?.sourceId ?? null,
            entry.binding?.unitId ?? null,
            entry.binding?.bindingRevision ?? null,
          ]),
        )
        .update(bytes)
        .digest("hex");
      if (id !== hash(bytes) && id !== scoped) {
        blockers.push("inbox-content-mismatch");
        continue;
      }
      entries.push({
        entry,
        metadata: id + ".json",
        pdf: id + ".pdf",
        token: hash(JSON.stringify([metadata.sha256, pdf.sha256])),
      });
    }
    for (const a of artifacts.filter((a) => a.name.startsWith(".recovery-acks/"))) {
      let value;
      try {
        value = JSON.parse(a.bytes);
      } catch {
        blockers.push("inbox-ack-damaged");
        continue;
      }
      if (
        !object(value) ||
        Object.keys(value).length !== 4 ||
        value.version !== 1 ||
        value.acknowledged !== true ||
        typeof value.id !== "string" ||
        !hex.test(value.token) ||
        a.name !== ackPath(value.id, value.token).split(path.sep).join("/")
      ) {
        blockers.push("inbox-ack-unsupported");
        continue;
      }
      const entry = entries.find((e) => e.entry.id === value.id && e.token === value.token);
      if (!entry) {
        blockers.push("inbox-orphan-ack");
        continue;
      }
      acknowledgements.push({ name: a.name, value });
    }
    return { entries, acknowledgements, blockers };
  }
  return { list, settled, save, review, open, strictInventory };
}
module.exports = { createInboxStore };
