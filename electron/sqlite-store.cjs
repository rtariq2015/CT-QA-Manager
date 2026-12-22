"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const ids = require("./fs-identity.cjs");
const { createCatalog } = require("./catalog.cjs");
const { createQaState } = require("./portable-location.cjs");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const fail = (code) => {
  throw new Error(code);
};
// Only substitute the parser's voltage placeholder and append a recovered
// kernel. Location, position and other labels must survive byte for byte.
function enrichedContext(old, next) {
  let context = old.context;
  if (typeof context !== "string") return false;
  if (old.kv == null && Number.isFinite(next.kv))
    context = context.replace(/^Voltage unknown(?= · |$)/, next.kv + " kV");
  if (!old.kernel && next.kernel) context += " · " + next.kernel;
  return next.context === context;
}

// Rereads may fill omitted context or add readings. Never discard a reading,
// change a numeric result/limit or silently combine two previous readings.
function preservesReadings(before, after) {
  if (JSON.stringify(before) === JSON.stringify(after)) return true;
  const remaining = [...after];
  return before.every((old) => {
    const index = remaining.findIndex(
      (next) =>
        Object.entries(old).every(
          ([field, value]) =>
            (field === "context" && enrichedContext(old, next)) ||
            (field === "kernel" && !value && next.kernel) ||
            next[field] === value,
        ) &&
        ["tube", "slice", "mode", "baseline", "referenceDate", "limitSource"].every(
          (k) => old[k] === next[k],
        ),
    );
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}

/** Main-process authority. Paths come only from main's fixed program/userData roots. */
function createSqliteStore({ programRoot, libraryRoot, schema, staging = false }) {
  fs.mkdirSync(programRoot, { recursive: true });
  const root = fs.realpathSync(programRoot);
  if (fs.lstatSync(programRoot).isSymbolicLink()) fail("QA_SQLITE_ROOT_UNSAFE");
  const directory = path.join(root, "QA State"),
    file = path.join(directory, "ctqa.sqlite");
  if (fs.existsSync(path.join(root, "CTQA-transfer.pending")) !== staging)
    fail("QA_TRANSFER_INCOMPLETE");
  if (!staging && fs.existsSync(path.join(directory, "transfer.pending")))
    fail("QA_TRANSFER_INCOMPLETE");
  const legacy = path.join(root, "Settings.json");
  // No implicit migration, cache import, repair or downgrade of a legacy library.
  if (fs.existsSync(legacy)) fail("QA_SQLITE_LEGACY_MIGRATION_REQUIRED");
  const exists = fs.existsSync(file);
  if (
    !exists &&
    ((fs.existsSync(libraryRoot) && fs.readdirSync(libraryRoot).length) ||
      (fs.existsSync(directory) && fs.readdirSync(directory).length))
  )
    fail("QA_SQLITE_LEGACY_MIGRATION_REQUIRED");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(directory).isSymbolicLink() || fs.realpathSync(directory) !== directory)
    fail("QA_SQLITE_ROOT_UNSAFE");
  const project = createQaState({ programRoot: root, schema }).project;
  let db,
    closed = false;
  const owner = randomUUID();
  const checkedFile = (target = file) => {
    const stat = ids.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !ids.valid(stat))
      fail("QA_SQLITE_FILE_UNSAFE");
    return stat;
  };
  if (exists) {
    checkedFile();
    for (const suffix of ["-journal", "-wal", "-shm"]) {
      const sidecar = file + suffix;
      if (fs.lstatSync(sidecar, { throwIfNoEntry: false })) {
        if (suffix !== "-journal") fail("QA_SQLITE_UNEXPECTED_SIDECAR");
        checkedFile(sidecar);
      }
    }
  } else {
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  try {
    // Hold SQLite's OS lock until close. A PID from a prior machine or boot
    // cannot establish ownership. A writable first read lets SQLite roll back
    // a hot DELETE journal before we check the document and schema.
    const admitted = ids.identity(checkedFile());
    db = new DatabaseSync(file);
    db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=500; PRAGMA synchronous=FULL; PRAGMA journal_size_limit=0;",
    );
    if (db.prepare("PRAGMA locking_mode=EXCLUSIVE").get().locking_mode !== "exclusive")
      fail("QA_SQLITE_LOCK_UNAVAILABLE");
    db.exec("BEGIN EXCLUSIVE");
    try {
      if (!ids.same(admitted, checkedFile())) fail("QA_SQLITE_STORAGE_CHANGED");
      if (
        exists &&
        (db.prepare("PRAGMA user_version").get().user_version !== 1 ||
          db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" ||
          db.prepare("SELECT value FROM meta WHERE key='format'").get()?.value !== "ctqa-sqlite-1")
      )
        fail("QA_SQLITE_SCHEMA_OR_INTEGRITY");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (db.prepare("PRAGMA journal_mode=DELETE").get().journal_mode !== "delete")
      fail("QA_SQLITE_JOURNAL_MODE");
    if (!exists) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
          CREATE TABLE catalog(key TEXT PRIMARY KEY,report_id TEXT UNIQUE NOT NULL,unit_id TEXT,date TEXT NOT NULL,digest TEXT NOT NULL,path TEXT NOT NULL,payload TEXT NOT NULL);
          CREATE INDEX catalog_unit_date ON catalog(unit_id,date);
          CREATE TABLE native_settings(id INTEGER PRIMARY KEY CHECK(id=1),text TEXT);
          CREATE TABLE settings_preimages(id INTEGER PRIMARY KEY,previous TEXT,next TEXT,at TEXT NOT NULL);
          CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),document TEXT NOT NULL);
          CREATE TABLE owner(id INTEGER PRIMARY KEY CHECK(id=1),pid INTEGER NOT NULL,nonce TEXT NOT NULL);
          PRAGMA user_version=1;`);
        const insert = db.prepare("INSERT INTO meta VALUES (?,?)");
        for (const [key, value] of [
          ["format", "ctqa-sqlite-1"],
          ["catalog_revision", "0"],
          ["fresh", "1"],
        ])
          insert.run(key, value);
        db.prepare("INSERT INTO native_settings VALUES (1,NULL)").run();
        db.prepare("INSERT INTO state VALUES (1,?)").run(
          JSON.stringify({ version: 1, rootId: randomUUID(), revision: 1, values: project({}) }),
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!staging) {
        const manifest = db.prepare("SELECT value FROM meta WHERE key='restore_files'").get();
        if (manifest) {
          require("./library-transfer.cjs").verifyFirstOpen(
            libraryRoot,
            JSON.parse(manifest.value),
          );
          db.exec("DELETE FROM meta WHERE key='restore_files'");
        }
      }
      db.prepare("INSERT OR REPLACE INTO owner VALUES (1,?,?)").run(process.pid, owner);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const initialIdentity = ids.identity(checkedFile());
    const check = () => {
      if (
        closed ||
        !ids.same(initialIdentity, checkedFile()) ||
        fs.realpathSync(programRoot) !== root
      )
        fail("QA_SQLITE_STORAGE_CHANGED");
      if (db.prepare("SELECT nonce FROM owner WHERE id=1").get()?.nonce !== owner)
        fail("QA_SQLITE_OWNER_CHANGED");
      if (fs.existsSync(legacy)) fail("QA_SQLITE_LEGACY_CONFLICT");
    };
    const transaction = (action) => {
      check();
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = action();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    };
    const validator = createCatalog(() => libraryRoot);
    const validate = (key, entry) => {
      const inventory = validator.strictInventory([
        { name: key + ".json", bytes: Buffer.from(JSON.stringify(entry)) },
      ]);
      if (inventory.blockers.length || inventory.entries.length !== 1)
        fail("QA_SQLITE_CATALOG_INVALID");
      schema.validatePrintedIdentity(
        entry.report.identity,
        entry.report.scanner,
        entry.report.pages,
      );
      const rel = path.relative(libraryRoot, path.resolve(libraryRoot, entry.path));
      if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
        fail("QA_SQLITE_PATH_INVALID");
    };
    const catalog = {
      generation() {
        check();
        return db.prepare("SELECT value FROM meta WHERE key='catalog_revision'").get().value;
      },
      entries() {
        check();
        return db
          .prepare("SELECT key,payload FROM catalog ORDER BY key")
          .all()
          .map((row) => ({ name: row.key + ".json", bytes: Buffer.from(row.payload) }));
      },
      // Commit an intent before creating an archive file. An interrupted
      // publication is never visible to the renderer as a saved report.
      prepare(key, entry) {
        entry = { ...entry, path: entry.path.replaceAll("\\", "/") };
        validate(key, entry);
        transaction(() => {
          if (db.prepare("SELECT 1 FROM catalog WHERE key=? OR path=?").get(key, entry.path))
            fail("QA_SQLITE_EXISTING_ARCHIVE");
          db.prepare("INSERT INTO meta VALUES (?,?)").run("pending:" + key, JSON.stringify(entry));
        });
      },
      pending() {
        check();
        return (
          db.prepare("SELECT 1 FROM meta WHERE key LIKE 'pending:%' LIMIT 1").get() !== undefined
        );
      },
      put(key, entry) {
        entry = { ...entry, path: entry.path.replaceAll("\\", "/") };
        validate(key, entry);
        transaction(() => {
          const pending = db.prepare("SELECT value FROM meta WHERE key=?").get("pending:" + key);
          if (pending) {
            if (pending.value !== JSON.stringify(entry)) fail("QA_SQLITE_PENDING_MISMATCH");
            verifyPending(entry);
            db.prepare("DELETE FROM meta WHERE key=?").run("pending:" + key);
          }
          const old = db.prepare("SELECT payload FROM catalog WHERE key=?").get(key);
          if (old) {
            const previous = JSON.parse(old.payload);
            if (
              previous.path.replaceAll("\\", "/") !== entry.path ||
              previous.digest !== entry.digest ||
              !preservesReadings(previous.report.measurements, entry.report.measurements) ||
              (previous.report.printedStatus === "Aborted" &&
                !["Aborted", "NOT OK"].includes(entry.report.printedStatus)) ||
              (previous.report.printedStatus === "NOT OK" &&
                entry.report.printedStatus !== "NOT OK")
            )
              fail("QA_SQLITE_IMMUTABLE_REPORT");
          }
          db.prepare("INSERT OR REPLACE INTO catalog VALUES (?,?,?,?,?,?,?)").run(
            key,
            entry.report.id,
            entry.report.identity?.unitId ?? null,
            entry.report.date,
            entry.digest,
            entry.path,
            JSON.stringify(entry),
          );
          db.prepare(
            "UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='catalog_revision'",
          ).run();
        });
      },
    };
    function verifyPending(entry) {
      const target = path.resolve(libraryRoot, entry.path);
      if (
        !/\.pdf$/i.test(entry.path) ||
        entry.path.split("/").some((x) => !x || x === ".." || x === "." || x.includes(":")) ||
        fs.lstatSync(libraryRoot).isSymbolicLink() ||
        fs.realpathSync(target) !== path.resolve(fs.realpathSync(libraryRoot), entry.path)
      )
        fail("QA_SQLITE_PENDING_PATH");
      const before = ids.identity(checkedFile(target));
      if (hash(fs.readFileSync(target)) !== entry.digest || !ids.same(before, checkedFile(target)))
        fail("QA_SQLITE_INCOMPLETE_ARCHIVE");
    }
    for (const row of db.prepare("SELECT key,value FROM meta WHERE key LIKE 'pending:%'").all()) {
      const key = row.key.slice(8),
        entry = JSON.parse(row.value);
      validate(key, entry);
      if (db.prepare("SELECT 1 FROM catalog WHERE key=? OR path=?").get(key, entry.path))
        fail("QA_SQLITE_PENDING_CONFLICT");
      const target = path.resolve(libraryRoot, entry.path);
      if (!fs.lstatSync(target, { throwIfNoEntry: false })) {
        // Interrupted before exclusive creation. The source can be imported normally.
        transaction(() => db.prepare("DELETE FROM meta WHERE key=?").run(row.key));
      } else {
        // Never overwrite, delete, or trust a partial or substituted PDF.
        catalog.put(key, entry);
      }
    }
    for (const row of db.prepare("SELECT key,payload FROM catalog").all())
      validate(row.key, JSON.parse(row.payload));
    const native = {
      read() {
        check();
        return db.prepare("SELECT text FROM native_settings WHERE id=1").get().text;
      },
      write(next, expected) {
        if (next !== null) {
          const config = schema.fromSettingsJson(next);
          if (config.sources.some((source) => source.user || source.credentialTarget))
            fail("QA_SQLITE_PRIVATE_CONFIG");
        }
        transaction(() => {
          if (native.read() !== expected) fail("QA_SQLITE_SETTINGS_CONFLICT");
          db.prepare("INSERT INTO settings_preimages(previous,next,at) VALUES (?,?,?)").run(
            expected,
            next,
            new Date().toISOString(),
          );
          db.prepare("UPDATE native_settings SET text=? WHERE id=1").run(next);
        });
      },
    };
    const state = {
      read() {
        check();
        const text = db.prepare("SELECT document FROM state WHERE id=1").get().document,
          doc = JSON.parse(text);
        project(doc.values);
        return {
          values: doc.values,
          token: {
            rootId: doc.rootId,
            revision: doc.revision,
            digest: hash(text),
            identity: "sqlite:" + doc.revision + ":" + hash(text),
          },
          cacheKey: hash(root),
        };
      },
      write(doc, expected) {
        return transaction(() => {
          const current = state.read();
          if (
            JSON.stringify(current.token) !== JSON.stringify(expected) ||
            doc.rootId !== current.token.rootId ||
            doc.revision !== current.token.revision + 1
          )
            fail("QA_STATE_CONFLICT");
          project(doc.values);
          db.prepare("UPDATE state SET document=? WHERE id=1").run(JSON.stringify(doc));
          return state.read();
        });
      },
      beforeBootstrap(legacyCache) {
        check();
        if (db.prepare("SELECT value FROM meta WHERE key='fresh'").get().value === "1") {
          if (
            legacyCache?.journalPending ||
            Object.values(legacyCache?.values ?? {}).some((value) => value !== null)
          )
            fail("QA_SQLITE_LEGACY_CACHE");
          transaction(() => db.prepare("UPDATE meta SET value='0' WHERE key='fresh'").run());
        }
      },
    };
    return {
      catalog,
      native,
      state,
      file,
      // Only the main-process transfer service can populate a new, unpublished store.
      importSnapshot({ values, entries, files }) {
        if (!staging || !fs.existsSync(path.join(root, "CTQA-transfer.pending")))
          fail("QA_TRANSFER_NOT_STAGED");
        const canonical = project(values);
        const nativeText = schema.toSettingsJson(JSON.parse(canonical["qa-settings"]));
        transaction(() => {
          if (
            native.read() !== null ||
            catalog.generation() !== "0" ||
            state.read().token.revision !== 1
          )
            fail("QA_TRANSFER_NOT_EMPTY");
          db.prepare("INSERT INTO meta VALUES ('restore_files',?)").run(JSON.stringify(files));
          const insert = db.prepare("INSERT INTO catalog VALUES (?,?,?,?,?,?,?)");
          for (const entry of entries) {
            const report = entry.report,
              key = hash(report.id);
            validate(key, entry);
            insert.run(
              key,
              report.id,
              report.identity?.unitId ?? null,
              report.date,
              entry.digest,
              entry.path,
              JSON.stringify(entry),
            );
          }
          db.prepare("UPDATE meta SET value=? WHERE key='catalog_revision'").run(
            String(entries.length),
          );
          db.prepare("UPDATE native_settings SET text=? WHERE id=1").run(nativeText);
          db.prepare("UPDATE state SET document=? WHERE id=1").run(
            JSON.stringify({ version: 1, rootId: randomUUID(), revision: 1, values: canonical }),
          );
        });
      },
      close() {
        if (closed) return;
        check();
        transaction(() => db.prepare("DELETE FROM owner WHERE id=1 AND nonce=?").run(owner));
        db.close();
        closed = true;
      },
    };
  } catch (error) {
    db?.close();
    if (error.code === "ERR_SQLITE_ERROR" && (error.errcode & 255) === 5)
      fail("QA_SQLITE_WRITER_BUSY");
    throw error;
  }
}
module.exports = { createSqliteStore };
