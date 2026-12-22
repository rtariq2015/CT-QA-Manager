"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { createHash } = require("node:crypto");
const { createQaState } = require("../../electron/portable-location.cjs");
const { createCatalog } = require("../../electron/catalog.cjs");
const { createInboxStore } = require("../../electron/inbox.cjs");
const { createSqliteStore } = require("../../electron/sqlite-store.cjs");
const { backup, recover, verifyBackup } = require("../../electron/library-transfer.cjs");
const seed = require("../sqlite-phase4/synthetic-seed.json");
const report = seed.incoming.report,
  bytes = Buffer.from(seed.incoming.document.base64, "base64");
const hash = (b) => createHash("sha256").update(b).digest("hex");
const manifest = (root) =>
  fs
    .readdirSync(root, { recursive: true })
    .sort()
    .filter((n) => fs.lstatSync(path.join(root, n)).isFile())
    .map((n) => [n, hash(fs.readFileSync(path.join(root, n)))]);
async function fixture(t, sources = [], pending, filed = false) {
  const schema = await import("../../electron/unit-schema.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-transfer-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const source = path.join(tmp, "old"),
    dest = path.join(tmp, "copies"),
    library = path.join(source, "QA Library");
  fs.mkdirSync(dest);
  fs.mkdirSync(library, { recursive: true });
  const config = schema.validateConfig({
    ...seed.snapshot.config,
    sources,
    assignments: pending
      ? {
          [pending]: {
            basis: "operator",
            unitId: seed.snapshot.config.units[0].id,
            model: seed.snapshot.config.units[0].model,
          },
        }
      : {},
    identifierMappings: [],
  });
  const native = schema.toSettingsJson(config);
  fs.writeFileSync(path.join(source, "Settings.json"), native);
  const pdf = path.join(library, "report.pdf");
  fs.writeFileSync(pdf, bytes);
  createCatalog(() => library).save({ reportId: report.id, report, target: pdf, bytes });
  createInboxStore(() => path.join(library, "Review Inbox")).save(
    "failed.pdf",
    "invalid-pdf",
    Buffer.from("synthetic invalid PDF"),
  );
  const values = {
    "qa-settings": JSON.stringify(config),
    "qa-filings": JSON.stringify({
      [report.id]: "Other",
      ...(filed ? { [pending]: "Monthly" } : {}),
    }),
    "qa-filing-history-v1": JSON.stringify({
      version: 1,
      coverage: "available-since-upgrade",
      entries: [{ id: report.id, type: "Other", at: 1 }],
    }),
  };
  const doc = createQaState({ programRoot: source, schema, nativeText: () => native }).bootstrap({
    values,
    cacheKey: null,
    journalPending: false,
  });
  const open = (root) =>
    createSqliteStore({ programRoot: root, libraryRoot: path.join(root, "QA Library"), schema });
  return { tmp, source, dest, library, pdf, schema, doc, open };
}
test("closed 5.9.15 to verified copy, independent SQLite backup and relocated restore", async (t) => {
  const { source, dest, schema, doc, open } = await fixture(t);
  const before = manifest(source);
  const converted = await recover(source, dest, schema);
  assert.deepEqual(manifest(source), before);
  assert.equal(converted.reports, 1);
  const first = await verifyBackup(converted.backup, schema);
  assert.deepEqual(first.values, doc.values);
  assert.equal(first.files.length, 3);
  fs.renameSync(source, source + "-offline");
  const store = open(converted.target);
  let saved;
  try {
    assert.deepEqual(store.state.read().values, doc.values);
    assert.equal(schema.fromSettingsJson(store.native.read()).units.length, 12);
    saved = await backup(converted.target, dest, schema, store);
  } finally {
    store.close();
  }
  assert.deepEqual(await verifyBackup(saved, schema), first);
  fs.renameSync(converted.target, converted.target + "-offline");
  const restored = await recover(saved, dest, schema);
  const reopened = open(restored.target);
  try {
    const folder = path.join(restored.target, "QA Library");
    const rows = createCatalog(
      () => folder,
      () => reopened.catalog,
    ).reports("ctqa://app/");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].printedStatus, "NOT OK");
    assert.deepEqual(rows[0].measurements, report.measurements);
    assert.deepEqual(reopened.state.read().values, doc.values);
    assert.deepEqual(fs.readFileSync(path.join(folder, "report.pdf")), bytes);
    assert.equal(
      (await createInboxStore(() => path.join(folder, "Review Inbox")).list()).length,
      1,
    );
  } finally {
    reopened.close();
  }
});
for (const [reason, damage] of [
  ["missing PDF", (f) => fs.unlinkSync(f.pdf)],
  ["corrupt PDF", (f) => fs.appendFileSync(f.pdf, "changed")],
  ["untracked file", (f) => fs.writeFileSync(path.join(f.library, "orphan.pdf"), bytes)],
  [
    "unfinished save",
    (f) => fs.writeFileSync(path.join(f.source, "QA State", "ctqa-setup-journal.json"), "{}"),
  ],
  [
    "inconsistent settings",
    (f) => {
      const p = path.join(f.source, "Settings.json");
      const s = JSON.parse(fs.readFileSync(p));
      s.MonthlyDueDay = s.MonthlyDueDay === 1 ? 2 : 1;
      fs.writeFileSync(p, JSON.stringify(s));
    },
  ],
  [
    "incomplete Inbox",
    (f) => {
      const dir = path.join(f.library, "Review Inbox");
      fs.unlinkSync(
        path.join(
          dir,
          fs.readdirSync(dir).find((x) => x.endsWith(".pdf")),
        ),
      );
    },
  ],
  [
    "nested destination",
    (f) => {
      f.dest = f.library;
    },
  ],
  [
    "damaged catalog",
    (f) => {
      const dir = path.join(f.library, ".catalog");
      fs.writeFileSync(path.join(dir, fs.readdirSync(dir)[0]), "{");
    },
  ],
  [
    "unrelated history",
    (f) => {
      const p = path.join(f.source, "QA State", "qa-state.json");
      const s = JSON.parse(fs.readFileSync(p));
      s.values["qa-filings"] = "{}";
      fs.writeFileSync(p, JSON.stringify(s));
    },
  ],
]) {
  test("refuses " + reason + " and preserves original", async (t) => {
    const f = await fixture(t);
    damage(f);
    const before = manifest(f.tmp);
    await assert.rejects(recover(f.source, f.dest, f.schema));
    assert.deepEqual(manifest(f.tmp), before);
  });
}
test("a damaged or incomplete backup never produces a restored output", async (t) => {
  const f = await fixture(t),
    saved = await backup(f.source, f.dest, f.schema);
  const file = path.join(saved, "snapshot.json"),
    original = fs.readFileSync(file);
  fs.appendFileSync(file, " ");
  await assert.rejects(recover(saved, f.dest, f.schema), /BACKUP_DIGEST/);
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(saved, "CTQA-transfer.pending"), "incomplete");
  await assert.rejects(recover(saved, f.dest, f.schema), /INCOMPLETE/);
  assert.equal(fs.readdirSync(f.dest).length, 1);
});
test("interruption after database creation leaves a blocked target and retry is independent", async (t) => {
  const f = await fixture(t),
    saved = await backup(f.source, f.dest, f.schema);
  const original = fs.fsyncSync;
  try {
    fs.fsyncSync = function (fd) {
      if (fs.fstatSync(fd).size === bytes.length) throw Error("simulated full disk");
      return original(fd);
    };
    await assert.rejects(recover(saved, f.dest, f.schema), /full disk/);
  } finally {
    fs.fsyncSync = original;
  }
  const partial = path.join(
    f.dest,
    fs.readdirSync(f.dest).find((n) => n.startsWith("CT QA recovered")),
  );
  assert.throws(() => f.open(partial), /INCOMPLETE/);
  const retry = await recover(saved, f.dest, f.schema);
  assert.notEqual(retry.target, partial);
  f.open(retry.target).close();
});
test("keeps all 24 source bindings but leaves network account information behind", async (t) => {
  const sources = structuredClone(seed.snapshot.config.sources);
  Object.assign(sources[0], {
    kind: "network",
    path: "\\\\synthetic.invalid\\qa",
    user: "SYNTHETIC-USER",
    credentialTarget: "SYNTHETIC-LOGIN",
  });
  const f = await fixture(t, sources);
  const original = manifest(f.source);
  const result = await recover(f.source, f.dest, f.schema);
  const saved = await verifyBackup(result.backup, f.schema);
  const restored = JSON.parse(saved.values["qa-settings"]).sources;
  assert.equal(restored.length, 24);
  assert.deepEqual(
    restored.map((s) => [s.id, s.unitId, s.path, s.bindingRevision]),
    sources.map((s) => [s.id, s.unitId, s.path, s.bindingRevision]),
  );
  assert.doesNotMatch(JSON.stringify(saved), /SYNTHETIC-USER|SYNTHETIC-LOGIN/);
  assert.deepEqual(manifest(f.source), original);
});
test("refuses a legacy PDF replaced during the copy", async (t) => {
  const f = await fixture(t);
  const started = backup(f.source, f.dest, f.schema);
  setImmediate(() => fs.appendFileSync(f.pdf, "changed"));
  await assert.rejects(started, /MISMATCH|CHANGED/);
  for (const file of fs.readdirSync(f.dest))
    assert.ok(fs.existsSync(path.join(f.dest, file, "CTQA-transfer.pending")));
});
test("two restores never share live database files or replace a prior recovery", async (t) => {
  const f = await fixture(t);
  const first = await recover(f.source, f.dest, f.schema);
  const before = manifest(first.target);
  const second = await recover(first.backup, f.dest, f.schema);
  assert.notEqual(first.target, second.target);
  assert.deepEqual(manifest(first.target), before);
  const a = f.open(first.target),
    b = f.open(second.target);
  try {
    assert.notEqual(a.state.read().token.rootId, b.state.read().token.rootId);
    assert.deepEqual(a.state.read().values, b.state.read().values);
  } finally {
    a.close();
    b.close();
  }
});
test("a corrupt payload or a link cannot be accepted as a report", async (t) => {
  const f = await fixture(t),
    saved = await backup(f.source, f.dest, f.schema);
  const pdf = path.join(saved, "payload", "report.pdf");
  fs.appendFileSync(pdf, "changed");
  await assert.rejects(recover(saved, f.dest, f.schema), /MISMATCH/);
  fs.unlinkSync(pdf);
  try {
    fs.symlinkSync(f.pdf, pdf);
  } catch (e) {
    if (["EPERM", "ENOTSUP", "EACCES"].includes(e.code)) return;
    throw e;
  }
  await assert.rejects(recover(saved, f.dest, f.schema), /UNSAFE_FILE/);
});
test("first launch detects an incomplete or damaged copy, then accepts the complete library", async (t) => {
  const f = await fixture(t);
  const result = await recover(f.source, f.dest, f.schema);
  const program = path.join(f.tmp, "new-install");
  fs.mkdirSync(program);
  fs.cpSync(path.join(result.target, "QA State"), path.join(program, "QA State"), {
    recursive: true,
  });
  assert.throws(() => f.open(program));
  const folder = path.join(program, "QA Library");
  fs.cpSync(path.join(result.target, "QA Library"), folder, { recursive: true });
  fs.appendFileSync(path.join(folder, "report.pdf"), "corrupt");
  assert.throws(() => f.open(program), /PARTIAL_COPY/);
  fs.writeFileSync(path.join(folder, "report.pdf"), bytes);
  const store = f.open(program);
  try {
    assert.deepEqual(store.state.read().values, f.doc.values);
  } finally {
    store.close();
  }
});

test("interrupted scanner choice survives backup and restore without inventing a PDF", async (t) => {
  const pending = "report-v2-" + hash("synthetic pending decision");
  const { source, dest, schema, open, doc } = await fixture(t, [], pending);
  const converted = await recover(source, dest, schema);
  const store = open(converted.target);
  let copy;
  try {
    copy = await backup(converted.target, dest, schema, store);
  } finally {
    store.close();
  }
  const restored = await recover(copy, dest, schema);
  assert.equal(restored.reports, 1);
  const check = open(restored.target);
  try {
    assert.deepEqual(check.state.read().values, doc.values);
    assert.equal(
      schema.fromSettingsJson(check.native.read()).assignments[pending].basis,
      "operator",
    );
  } finally {
    check.close();
  }
});
test("a completed filing without a PDF or an arbitrary missing report ID still blocks transfer", async (t) => {
  for (const [pending, filed] of [
    ["report-v2-" + hash("missing"), true],
    ["invalid-id", false],
  ]) {
    const { source, dest, schema } = await fixture(t, [], pending, filed);
    await assert.rejects(backup(source, dest, schema), /DANGLING/);
  }
});
