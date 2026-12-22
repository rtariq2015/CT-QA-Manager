"use strict";
// A logical backup contains the current validated library, never a running SQLite
// file, a Chromium profile, prior settings preimages or a login store.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { isDeepStrictEqual: equal } = require("node:util");
const { createQaState } = require("./portable-location.cjs");
const { createCatalog } = require("./catalog.cjs");
const { createInboxStore } = require("./inbox.cjs");

const hash = (b) => createHash("sha256").update(b).digest("hex");
const marker = "CTQA-backup-v6.json";
const pending = "CTQA-transfer.pending";
const library = "QA Library";
const state = "QA State";
const requireValid = (ok, reason = "INVALID") => {
  if (!ok) throw Error("QA_TRANSFER_" + reason);
};
function directory(dir) {
  const full = path.resolve(dir);
  requireValid(
    fs.lstatSync(full).isDirectory() && fs.realpathSync(full) === full,
    "UNSAFE_DIRECTORY",
  );
  return full;
}
function relative(name) {
  requireValid(typeof name === "string" && name.length < 4096, "PATH");
  const parts = name.replaceAll("\\", "/").split("/");
  requireValid(
    parts.length <= 40 &&
      parts.every(
        (p) =>
          p &&
          !/[<>:"|?*\x00-\x1f]|[. ]$/.test(p) &&
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p),
      ),
    "PATH",
  );
  return parts.join("/");
}
function read(file, limit = 256 * 1024 * 1024) {
  const stat = fs.lstatSync(file, { bigint: true });
  requireValid(
    stat.isFile() &&
      stat.nlink === 1n &&
      stat.size <= BigInt(limit) &&
      fs.realpathSync(file) === file,
    "UNSAFE_FILE",
  );
  const fd = fs.openSync(file, "r");
  try {
    const same = () => {
      const s = fs.fstatSync(fd, { bigint: true });
      requireValid(
        s.dev === stat.dev &&
          s.ino === stat.ino &&
          s.size === stat.size &&
          s.mtimeNs === stat.mtimeNs,
        "CHANGED",
      );
    };
    same();
    const bytes = fs.readFileSync(fd);
    same();
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}
function write(root, name, bytes) {
  const file = path.join(root, relative(name));
  let parent = directory(root);
  for (const part of relative(name).split("/").slice(0, -1)) {
    parent = path.join(parent, part);
    if (!fs.existsSync(parent)) fs.mkdirSync(parent, { mode: 0o700 });
    directory(parent);
  }
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  requireValid(read(file).equals(Buffer.from(bytes)), "READBACK");
}
function list(root) {
  const files = [],
    seen = new Set();
  function visit(dir, prefix) {
    for (const name of fs.readdirSync(directory(dir)).sort()) {
      const key = prefix + name;
      requireValid(
        relative(key) === key && !seen.has(key.toLowerCase()) && seen.size < 100000,
        "AMBIGUOUS",
      );
      seen.add(key.toLowerCase());
      const item = path.join(dir, name);
      if (fs.lstatSync(item).isDirectory()) visit(item, key + "/");
      else files.push(key);
    }
  }
  if (fs.existsSync(root)) visit(root, "");
  return files;
}
function reserve(parent, source, label) {
  const base = directory(parent);
  {
    const rel = path.relative(source, base);
    requireValid(
      path.isAbsolute(rel) || rel === ".." || rel.startsWith(".." + path.sep),
      "DESTINATION",
    );
  }
  const root = path.join(
    base,
    "CT QA " + label + " " + new Date().toISOString().replaceAll(":", "-") + " " + randomUUID(),
  );
  fs.mkdirSync(root, { mode: 0o700 });
  write(root, pending, "Incomplete. Do not use this copy.");
  return root;
}
function metadata(root, schema, store, staging = false) {
  const folder = path.join(root, library);
  const portable = createQaState({ programRoot: root, schema });
  const expected = store ? "ctqa.sqlite" : "qa-state.json";
  // Exclusive DELETE mode can retain its empty rollback file between transactions.
  const members = list(path.join(root, state)).filter((name) => {
    if (!store || name !== "ctqa.sqlite-journal") return true;
    const stat = fs.lstatSync(path.join(root, state, name));
    return !stat.isFile() || stat.nlink !== 1 || stat.size !== 0;
  });
  requireValid(
    equal(members, staging ? [expected, "transfer.pending"] : [expected]) &&
      !fs.existsSync(path.join(root, "ctqa-setup-journal.json")),
    "PENDING",
  );
  requireValid(!store?.catalog.pending(), "PENDING");
  const doc = store ? store.state.read() : portable.read();
  requireValid(doc?.values?.["qa-settings"], "MISSING_SETTINGS");
  const native = store
    ? store.native.read()
    : read(path.join(root, "Settings.json"), 8 * 1024 * 1024).toString();
  const config = schema.fromSettingsJson(native);
  const clean = {
    ...config,
    sources: config.sources.map(({ user: _user, credentialTarget: _target, ...s }) => s),
  };
  requireValid(
    schema.toSettingsJson(clean) === schema.toSettingsJson(JSON.parse(doc.values["qa-settings"])),
    "SETTINGS_CONFLICT",
  );
  const artifacts = store
    ? store.catalog.entries()
    : list(path.join(folder, ".catalog")).map((name) => ({
        name,
        bytes: read(path.join(folder, ".catalog", name), 8 * 1024 * 1024),
      }));
  const inventory = createCatalog(() => folder).strictInventory(artifacts);
  requireValid(!inventory.blockers.length, "CATALOG");
  const entries = inventory.entries.map(({ record }) => ({
    ...record,
    path: relative(record.path),
  }));
  return {
    version: 1,
    values: doc.values,
    entries,
    revision: doc.token.revision,
    generation: store?.catalog.generation(),
  };
}
async function inspect(root, schema, meta, kind) {
  const folder = path.join(root, kind === "backup" ? "payload" : library);
  const values = createQaState({ programRoot: root, schema }).project(meta.values);
  requireValid(
    meta.version === 1 && equal(values, meta.values) && Array.isArray(meta.entries),
    "STATE",
  );
  const config = schema.validateConfig(JSON.parse(values["qa-settings"]));
  const files = new Map(),
    ids = new Set(),
    paths = new Set();
  const inventory = createCatalog(() => folder).strictInventory(
    meta.entries.map((entry) => ({
      name: hash(entry.report.id) + ".json",
      bytes: Buffer.from(JSON.stringify(entry)),
    })),
  );
  requireValid(
    !inventory.blockers.length && inventory.entries.length === meta.entries.length,
    "CATALOG",
  );
  for (const { report, path: name, digest } of meta.entries) {
    requireValid(
      name === relative(name) &&
        /\.pdf$/i.test(name) &&
        !name.startsWith("Review Inbox/") &&
        !name.startsWith(".catalog/"),
      "PATH",
    );
    requireValid(!ids.has(report.id) && !paths.has(name.toLowerCase()), "DUPLICATE");
    ids.add(report.id);
    paths.add(name.toLowerCase());
    schema.validatePrintedIdentity(report.identity, report.scanner, report.pages);
    const decision = config.assignments[report.id];
    if (decision)
      schema.validateAssignmentEvidence(
        report,
        config.units.find((u) => u.id === decision.unitId),
        config.units,
        config.identifierMappings,
      );
    if (report.identity?.state === "assigned" && !decision)
      requireValid(
        config.units.some(
          (u) =>
            u.id === report.identity.unitId &&
            u.model === report.scanner &&
            u.archiveRoot === report.identity.archiveRoot,
        ),
        "SCANNER",
      );
    requireValid(!report.contentDigest || report.contentDigest === digest, "DIGEST");
    files.set(name, digest);
  }
  const filings = JSON.parse(values["qa-filings"] ?? "{}");
  const history = JSON.parse(values["qa-filing-history-v1"] ?? '{"entries":[]}').entries;
  const chain = new Map(Object.entries(filings));
  for (const entry of history) {
    requireValid(ids.has(entry.id) && chain.get(entry.id) === entry.type, "HISTORY");
    if (entry.previous === undefined) chain.delete(entry.id);
    else chain.set(entry.id, entry.previous);
  }
  // Operator decisions are saved before the PDF. A failed first import can
  // leave a pending, content-scoped v2 decision. Preserve it in settings only.
  // Unit and model are validated above. Completed records still require PDFs.
  for (const id of Object.keys(config.assignments)) {
    requireValid(ids.has(id) || /^report-v2-[a-f0-9]{64}$/.test(id), "DANGLING");
  }
  for (const id of [
    ...Object.keys(filings),
    ...meta.entries.flatMap((e) => e.report.contentVariantOf ?? []),
  ])
    requireValid(ids.has(id), "DANGLING");
  const seen = new Set(),
    inbox = [];
  for (const name of list(folder)) {
    if (kind === "legacy" && name.startsWith(".catalog/")) continue;
    if (seen.size % 32 === 0) await new Promise((resolve) => setImmediate(resolve));
    const bytes = read(path.join(folder, name));
    const digest = hash(bytes);
    if (name.startsWith("Review Inbox/")) {
      inbox.push({
        name: name.slice("Review Inbox/".length),
        bytes: name.endsWith(".pdf") ? undefined : bytes,
        sha256: digest,
        byteLength: bytes.length,
      });
      files.set(name, digest);
    } else requireValid(files.get(name) === digest, "PDF_MISMATCH");
    seen.add(name);
  }
  requireValid(seen.size === files.size, "MISSING_PDF");
  const checked = await createInboxStore(() => path.join(folder, "Review Inbox")).strictInventory(
    inbox,
    async (file) => read(path.join(folder, "Review Inbox", file.name)),
  );
  requireValid(!checked.blockers.length, "INBOX");
  return {
    version: 1,
    values,
    entries: meta.entries,
    files: [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}
async function copyFiles(source, target, snapshot) {
  let count = 0;
  for (const [name, digest] of snapshot.files) {
    if (count++ % 16 === 0) await new Promise((resolve) => setImmediate(resolve));
    const bytes = read(path.join(source, name));
    requireValid(hash(bytes) === digest, "CHANGED");
    write(target, name, bytes);
  }
}
async function verifyBackup(root, schema, building = false) {
  directory(root);
  requireValid(building || !fs.existsSync(path.join(root, pending)), "INCOMPLETE");
  const seal = JSON.parse(read(path.join(root, marker), 4096));
  const bytes = read(path.join(root, "snapshot.json"));
  requireValid(seal.format === "ctqa-library-1" && seal.sha256 === hash(bytes), "BACKUP_DIGEST");
  const snapshot = JSON.parse(bytes);
  requireValid(equal(await inspect(root, schema, snapshot, "backup"), snapshot), "BACKUP_MISMATCH");
  return snapshot;
}
async function backup(source, parent, schema, store) {
  const root = directory(source);
  const kind = store ? "sqlite" : "legacy";
  const initial = metadata(root, schema, store);
  const snapshot = await inspect(root, schema, initial, kind);
  const target = reserve(parent, root, "backup");
  fs.mkdirSync(path.join(target, "payload"), { mode: 0o700 });
  await copyFiles(path.join(root, library), path.join(target, "payload"), snapshot);
  const bytes = Buffer.from(JSON.stringify(snapshot));
  write(target, "snapshot.json", bytes);
  write(target, marker, JSON.stringify({ format: "ctqa-library-1", sha256: hash(bytes) }));
  requireValid(equal(await verifyBackup(target, schema, true), snapshot), "BACKUP_MISMATCH");
  const final = metadata(root, schema, store);
  requireValid(
    equal(initial, final) && equal(await inspect(root, schema, final, kind), snapshot),
    "CHANGED",
  );
  requireValid(equal(initial, metadata(root, schema, store)), "CHANGED");
  fs.unlinkSync(path.join(target, pending));
  return target;
}
async function recover(source, parent, schema) {
  const root = directory(source);
  requireValid(!fs.existsSync(path.join(root, pending)), "INCOMPLETE");
  const fromBackup = fs.existsSync(path.join(root, marker));
  const saved = fromBackup ? root : await backup(root, parent, schema);
  const snapshot = await verifyBackup(saved, schema);
  const target = reserve(parent, saved, "recovered");
  const libraryRoot = path.join(target, library);
  const { createSqliteStore } = require("./sqlite-store.cjs");
  const open = () => createSqliteStore({ programRoot: target, libraryRoot, schema, staging: true });
  let store = open();
  try {
    write(target, "QA State/transfer.pending", "Not verified");
    store.importSnapshot(snapshot);
  } finally {
    store.close();
  }
  fs.mkdirSync(libraryRoot, { mode: 0o700 });
  await copyFiles(path.join(saved, "payload"), libraryRoot, snapshot);
  store = open();
  try {
    const check = await inspect(target, schema, metadata(target, schema, store, true), "sqlite");
    requireValid(equal(check, snapshot), "REOPEN");
  } finally {
    store.close();
  }
  requireValid(equal(await verifyBackup(saved, schema), snapshot), "CHANGED");
  fs.unlinkSync(path.join(target, state, "transfer.pending"));
  fs.unlinkSync(path.join(target, pending));
  return { target, backup: saved, reports: snapshot.entries.length };
}
// Recheck after copying the two recovered directories into a new installation.
// Only paths enumerated from disk are opened, never paths supplied by a database.
function verifyFirstOpen(folder, expected) {
  directory(folder);
  const names = list(folder).sort();
  requireValid(Array.isArray(expected) && names.length === expected.length, "PARTIAL_COPY");
  for (const [i, name] of names.entries()) {
    requireValid(
      expected[i][0] === name && hash(read(path.join(folder, name))) === expected[i][1],
      "PARTIAL_COPY",
    );
  }
}
module.exports = { backup, recover, verifyBackup, verifyFirstOpen };
