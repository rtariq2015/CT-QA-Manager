"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const KEYS = Object.freeze([
  "qa-settings",
  "qa-filings",
  "qa-filing-history-v1",
  "qa-log",
  "qa-scan-history",
  "qa-folder-checks",
  "qa-theme",
  "qa-compact",
]);
const LIMIT = 8 * 1024 * 1024;
const hash = (v) => createHash("sha256").update(v).digest("hex");
const fail = (code) => {
  throw new Error(code);
};
function locations(programRoot) {
  const program = fs.realpathSync(path.resolve(programRoot));
  if (!fs.lstatSync(program).isDirectory()) fail("QA_LOCATION_INVALID");
  return {
    program,
    outer: path.dirname(program),
    state: path.join(program, "QA State"),
    file: path.join(program, "QA State", "qa-state.json"),
    cacheKey: hash(program),
  };
}
function safeTree(value, depth = 0) {
  if (depth > 24) fail("QA_STATE_LIMIT");
  if (typeof value === "number" && !Number.isFinite(value)) fail("QA_STATE_INVALID");
  if (
    typeof value === "string" &&
    (value.length > 16384 || /(?:blob:|https?:\/\/|file:\/\/|ctqa:\/\/)/i.test(value))
  )
    fail("QA_STATE_PRIVATE_VALUE");
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      safeTree(v, depth + 1);
    }
  }
}
function createQaState({
  programRoot,
  schema,
  pending = () => false,
  nativeText = () => null,
  hasLibrary = () => false,
  beforeCreate = () => {},
  libraryDirectory = () => path.join(path.resolve(programRoot), "QA Library"),
  database,
}) {
  const place = locations(programRoot);
  function project(values) {
    if (
      !values ||
      typeof values !== "object" ||
      Array.isArray(values) ||
      Object.keys(values).some((k) => !KEYS.includes(k))
    )
      fail("QA_STATE_KEYS");
    const result = {};
    for (const key of KEYS) {
      let text = values[key] ?? null;
      if (
        text !== null &&
        (typeof text !== "string" ||
          Buffer.byteLength(text) > (key === "qa-filing-history-v1" ? 2 * 1024 * 1024 : LIMIT))
      )
        fail("QA_STATE_LIMIT");
      if (text !== null) {
        if (key === "qa-theme") {
          if (!["light", "dark"].includes(text)) fail("QA_STATE_INVALID");
        } else if (key === "qa-compact") {
          if (!["0", "1"].includes(text)) fail("QA_STATE_INVALID");
        } else {
          let value = JSON.parse(text);
          if (key === "qa-settings") {
            const c = schema.validateConfig(value);
            value = {
              ...c,
              sources: c.sources.map(({ user: _u, credentialTarget: _c, ...s }) => s),
            };
            if (value.sources.some((s) => /^(?:blob:|https?:|file:|ctqa:)/i.test(s.path)))
              fail("QA_STATE_PRIVATE_VALUE");
            text = JSON.stringify(value);
          } else if (key === "qa-filings") {
            if (
              !value ||
              typeof value !== "object" ||
              Array.isArray(value) ||
              Object.values(value).some((v) => !["Daily", "Monthly", "Other"].includes(v))
            )
              fail("QA_STATE_FILINGS");
          } else if (key === "qa-filing-history-v1") {
            if (
              !value ||
              Object.keys(value).sort().join() !== "coverage,entries,version" ||
              value.version !== 1 ||
              value.coverage !== "available-since-upgrade" ||
              !Array.isArray(value.entries) ||
              value.entries.length > 10000
            )
              fail("QA_STATE_HISTORY");
            for (const e of value.entries)
              if (
                !e ||
                typeof e.id !== "string" ||
                !e.id.length ||
                e.id.length > 4096 ||
                Object.keys(e).some(
                  (k) => !["id", "type", "previous", "at", "batchId", "note"].includes(k),
                ) ||
                !["Daily", "Monthly", "Other"].includes(e.type) ||
                (e.previous !== undefined && !["Daily", "Monthly", "Other"].includes(e.previous)) ||
                !Number.isSafeInteger(e.at) ||
                e.at < 0 ||
                (e.note !== undefined &&
                  (typeof e.note !== "string" ||
                    !e.note.trim() ||
                    e.note.length > 300 ||
                    Array.from(e.note).some(
                      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
                    ))) ||
                (e.batchId !== undefined && (!Number.isSafeInteger(e.batchId) || e.batchId < 1))
              )
                fail("QA_STATE_HISTORY");
          } else if (key === "qa-log") {
            if (
              !Array.isArray(value) ||
              value.length > 2000 ||
              value.some(
                (e) =>
                  !e ||
                  Object.keys(e).sort().join() !== "area,at,id,level,message" ||
                  !Number.isSafeInteger(e.id) ||
                  typeof e.at !== "string" ||
                  typeof e.message !== "string" ||
                  !["info", "success", "warning", "error"].includes(e.level) ||
                  !["folder", "file", "filing", "settings", "app"].includes(e.area),
              )
            )
              fail("QA_STATE_LOG");
            value = value.map((e) => ({
              ...e,
              message: e.message
                .replace(/(password|passwd|pwd|secret|token)\s*[:=]\s*\S+/gi, "$1=[hidden]")
                .replace(/(?:blob:|https?:\/\/|file:\/\/|ctqa:\/\/)\S*/gi, "[local resource]"),
            }));
            text = JSON.stringify(value);
          } else if (key === "qa-scan-history") {
            const fields = [
              "at",
              "source",
              "configuredFolder",
              "trigger",
              "durationMs",
              "sourceReadMs",
              "found",
              "unchanged",
              "read",
              "failed",
              "empty",
              "automaticallyFiled",
              "filedForReview",
              "cached",
              "queuedForReview",
              "duplicateReads",
              "printedNotOk",
              "saved",
              "archiveFailed",
              "readTimingMs",
              "readErrors",
              "reviewReasons",
              "reportsByScanner",
              "sourceError",
            ];
            if (
              !Array.isArray(value) ||
              value.length > 60 ||
              value.some(
                (e) =>
                  !e ||
                  typeof e !== "object" ||
                  typeof e.at !== "string" ||
                  Object.keys(e).some((k) => !fields.includes(k)) ||
                  (e.trigger !== undefined && !["startup", "scheduled", "recovery", "manual", "file-change"].includes(e.trigger)) ||
                  (e.duplicateReads !== undefined && (!Number.isSafeInteger(e.duplicateReads) || e.duplicateReads < 0)) ||
                  !["local", "network", "selected-files", "saved-catalog"].includes(e.source) ||
                  (e.sourceError &&
                    Object.keys(e.sourceError).some((k) => !["code", "nativeCode"].includes(k))),
              )
            )
              fail("QA_STATE_SCAN_HISTORY");
          } else if (
            !value ||
            typeof value !== "object" ||
            Array.isArray(value) ||
            Object.values(value).some(
              (v) =>
                !v ||
                typeof v !== "object" ||
                Array.isArray(v) ||
                Object.keys(v).some((k) => !["ok", "at", "successfulAt"].includes(k)) ||
                typeof v.at !== "string" ||
                (v.ok !== undefined && typeof v.ok !== "boolean"),
            )
          )
            fail("QA_STATE_CHECKS");
          if (!["qa-settings", "qa-filings", "qa-filing-history-v1"].includes(key)) safeTree(value);
        }
      }
      Object.defineProperty(result, key, { value: text, enumerable: true });
    }
    if (Buffer.byteLength(JSON.stringify(result)) > LIMIT - 2048) fail("QA_STATE_LIMIT");
    return result;
  }
  function directory() {
    const stat = fs.lstatSync(place.state);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail("QA_STATE_UNSAFE");
    if (
      fs
        .readdirSync(place.state)
        .some((n) => !["qa-state.json", "ctqa-setup-journal.json"].includes(n))
    )
      fail("QA_STATE_PENDING");
  }
  function read() {
    if (database) return database.read();
    if (!fs.existsSync(place.state)) return null;
    directory();
    if (!fs.existsSync(place.file)) return null;
    const before = fs.lstatSync(place.file, { bigint: true });
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1n ||
      before.size > BigInt(LIMIT)
    )
      fail("QA_STATE_UNSAFE");
    const text = fs.readFileSync(place.file, "utf8"),
      after = fs.lstatSync(place.file, { bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs
    )
      fail("QA_STATE_CHANGED");
    const doc = JSON.parse(text);
    if (
      !doc ||
      Object.keys(doc).sort().join() !== "revision,rootId,values,version" ||
      doc.version !== 1 ||
      !/^[a-f0-9-]{36}$/.test(doc.rootId) ||
      !Number.isSafeInteger(doc.revision) ||
      doc.revision < 1 ||
      JSON.stringify(project(doc.values)) !== JSON.stringify(doc.values)
    )
      fail("QA_STATE_INVALID");
    return {
      values: doc.values,
      token: {
        rootId: doc.rootId,
        revision: doc.revision,
        digest: hash(text),
        identity: `${after.dev}:${after.ino}:${after.size}:${after.mtimeNs}`,
      },
      cacheKey: place.cacheKey,
    };
  }
  function write(doc, expected) {
    if (database) return database.write(doc, expected);
    const before = read();
    if (JSON.stringify(before?.token ?? null) !== JSON.stringify(expected))
      fail("QA_STATE_CONFLICT");
    const text = JSON.stringify(doc);
    if (Buffer.byteLength(text) > LIMIT) fail("QA_STATE_LIMIT");
    const temp = path.join(place.state, "qa-state.pending");
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
      if (fs.readFileSync(temp, "utf8") !== text) fail("QA_STATE_READBACK");
      // Our pending file is excluded only for the exact final CAS check.
      const current = fs.existsSync(place.file) ? fs.lstatSync(place.file, { bigint: true }) : null;
      if (
        expected &&
        (!current ||
          `${current.dev}:${current.ino}:${current.size}:${current.mtimeNs}` !==
            expected.identity ||
          hash(fs.readFileSync(place.file)) !== expected.digest)
      )
        fail("QA_STATE_CONFLICT");
      if (!expected && current) fail("QA_STATE_CONFLICT");
      fs.renameSync(temp, place.file);
    } finally {
      fs.closeSync(fd);
    }
    const saved = read();
    if (!saved || saved.token.digest !== hash(text)) fail("QA_STATE_READBACK");
    return saved;
  }
  function recoveryBinding(existing, legacy) {
    const b = legacy.recovery;
    if (
      !b ||
      b.version !== 1 ||
      !b.token ||
      !b.pre ||
      Object.keys(b).some((k) => !["version", "token", "pre", "journal", "target"].includes(k)) ||
      Object.keys(b.token).sort().join() !== "digest,revision,rootId" ||
      typeof b.journal !== "string" ||
      b.journal.length > LIMIT ||
      b.journal !== legacy.journal ||
      b.token.rootId !== existing.token.rootId ||
      !Number.isSafeInteger(b.token.revision) ||
      b.token.revision < 1 ||
      !/^[a-f0-9]{64}$/.test(b.token.digest)
    )
      fail("QA_RECOVERY_DOCUMENT_MISMATCH");
    const pre = project(b.pre);
    const document = (revision, values) =>
      JSON.stringify({ version: 1, rootId: b.token.rootId, revision, values });
    if (hash(document(b.token.revision, pre)) !== b.token.digest)
      fail("QA_RECOVERY_DOCUMENT_MISMATCH");
    const j = JSON.parse(b.journal);
    if (![2, 3, 4].includes(j?.version) || !j.pre) fail("QA_RECOVERY_DOCUMENT_MISMATCH");
    const fromJournal = { ...pre, "qa-filings": j.pre.filings };
    if (j.version !== 4) fromJournal["qa-settings"] = j.pre.settings;
    if (j.version === 4 || Object.hasOwn(j.pre, "history"))
      fromJournal["qa-filing-history-v1"] = j.pre.history;
    if (JSON.stringify(project(fromJournal)) !== JSON.stringify(pre))
      fail("QA_RECOVERY_DOCUMENT_MISMATCH");
    if (existing.token.revision === b.token.revision && existing.token.digest === b.token.digest)
      return false;
    if (
      b.target &&
      existing.token.revision === b.token.revision + 1 &&
      hash(document(existing.token.revision, project(b.target))) === existing.token.digest
    )
      return true;
    fail("QA_RECOVERY_DOCUMENT_MISMATCH");
  }
  function assertAgreement(existing) {
    const local = existing.values["qa-settings"],
      native = nativeText();
    if (local === null) return;
    if (native === null) fail("QA_STATE_SETTINGS_CONFLICT");
    const projected = project({ "qa-settings": JSON.stringify(schema.fromSettingsJson(native)) })[
      "qa-settings"
    ];
    if (
      schema.toSettingsJson(schema.validateConfig(JSON.parse(projected))) !==
      schema.toSettingsJson(schema.validateConfig(JSON.parse(local)))
    )
      fail("QA_STATE_SETTINGS_CONFLICT");
  }
  const emptyDirectory = (dir) => {
    try {
      return fs.readdirSync(dir).length === 0;
    } catch (error) {
      if (error.code === "ENOENT") return true;
      throw error;
    }
  };
  /** No saved work of any kind is beside the program, including files the catalog cannot read. */
  function blank() {
    return (
      nativeText() === null && emptyDirectory(place.state) && emptyDirectory(libraryDirectory())
    );
  }
  return {
    place,
    project,
    read,
    blank,
    /** Owner-chosen empty workspace. The earlier profile is neither imported nor claimed. */
    startEmpty() {
      if (!blank()) fail("QA_STATE_NOT_BLANK");
      if (!fs.existsSync(place.state)) fs.mkdirSync(place.state, { mode: 0o700 });
      directory();
      return write({ version: 1, rootId: randomUUID(), revision: 1, values: project({}) }, null);
    },
    bootstrap(legacy) {
      database?.beforeBootstrap(legacy);
      if (
        legacy !== undefined &&
        (!legacy ||
          typeof legacy !== "object" ||
          Array.isArray(legacy) ||
          Object.keys(legacy).some(
            (k) => !["values", "journalPending", "cacheKey", "journal", "recovery"].includes(k),
          ) ||
          typeof legacy.journalPending !== "boolean" ||
          (legacy.cacheKey !== null &&
            (typeof legacy.cacheKey !== "string" || !/^[a-f0-9]{64}$/.test(legacy.cacheKey))))
      )
        fail("QA_STATE_REQUEST");
      const existing = read();
      if (existing) {
        if (legacy?.journalPending) {
          if (legacy.cacheKey !== place.cacheKey) fail("QA_RECOVERY_DOCUMENT_MISMATCH");
          return { ...existing, recoveryCommitted: recoveryBinding(existing, legacy) };
        }
        if (pending()) fail("QA_MIGRATION_RECOVERY_REQUIRED");
        assertAgreement(existing);
        return existing;
      }
      if (
        pending() ||
        legacy?.journalPending ||
        (legacy?.cacheKey && legacy.cacheKey !== place.cacheKey)
      )
        fail("QA_MIGRATION_RECOVERY_REQUIRED");
      const values = project(legacy?.values ?? {}),
        native = nativeText();
      const local = values["qa-settings"];
      if (hasLibrary() && local === null) fail("QA_MIGRATION_PROFILE_REQUIRED");
      if (native !== null) {
        const current = schema.fromSettingsJson(native);
        const sanitized = {
          ...current,
          sources: current.sources.map(({ user: _u, credentialTarget: _c, ...s }) => s),
        };
        if (
          local !== null &&
          schema.toSettingsJson(sanitized) !==
            schema.toSettingsJson(schema.validateConfig(JSON.parse(local)))
        )
          fail("QA_MIGRATION_CONFLICT");
      } else if (local !== null || (values["qa-filings"] !== null && values["qa-filings"] !== "{}"))
        fail("QA_MIGRATION_UNBOUND_PROFILE");
      beforeCreate();
      if (!fs.existsSync(place.state)) fs.mkdirSync(place.state, { mode: 0o700 });
      directory();
      return write({ version: 1, rootId: randomUUID(), revision: 1, values }, null);
    },
    compare(expected, values) {
      const current = read();
      if (!current || JSON.stringify(current.token) !== JSON.stringify(expected))
        fail("QA_STATE_CONFLICT");
      const checked = project(values);
      // A settings transaction may explain an old-document/native mismatch only
      // when its proposed new portable settings agree with the native readback.
      assertAgreement({ values: checked });
      if (JSON.stringify(checked) === JSON.stringify(current.values)) return current;
      if (current.token.revision >= Number.MAX_SAFE_INTEGER) fail("QA_STATE_REVISION_LIMIT");
      return write(
        {
          version: 1,
          rootId: current.token.rootId,
          revision: current.token.revision + 1,
          values: checked,
        },
        current.token,
      );
    },
  };
}
module.exports = { KEYS, locations, createQaState };
