"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { createSqliteStore } = require("../../electron/sqlite-store.cjs");
const { createCatalog } = require("../../electron/catalog.cjs");
const seed = require("../sqlite-phase4/synthetic-seed.json");
async function setup(t) {
  const schema = await import("../../electron/unit-schema.mjs");
  const programRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-review-"));
  const libraryRoot = path.join(programRoot, "QA Library");
  const file = path.join(programRoot, "QA State", "ctqa.sqlite");
  const open = () => createSqliteStore({ programRoot, libraryRoot, schema });
  t.after(() => fs.rmSync(programRoot, { recursive: true, force: true }));
  const store = open();
  const before = store.state.read();
  store.close();
  return { programRoot, libraryRoot, file, open, before };
}
test("a crashed writer with a hot rollback journal restores the last committed document", async (t) => {
  const { file, open, before } = await setup(t);
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `
   const db=new (require("node:sqlite").DatabaseSync)(process.argv[1]);
   db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA cache_size=3; BEGIN IMMEDIATE; UPDATE state SET document='uncommitted'; CREATE TABLE scratch(b);");
   const put=db.prepare("INSERT INTO scratch VALUES (zeroblob(8192))");
   for(let i=0;i<128;i++)put.run();
   process.exit(37);
 `,
      file,
    ],
    { encoding: "utf8", timeout: 20000 },
  );
  assert.equal(child.status, 37, child.stderr);
  const journal = fs.readFileSync(file + "-journal");
  assert.equal(journal.subarray(0, 8).toString("hex"), "d9d505f920a163d7");
  const next = open();
  try {
    assert.deepEqual(next.state.read(), before);
  } finally {
    next.close();
  }
});
test("an unlocked copied database with a reused PID is safe to reopen", async (t) => {
  const { file, open, before } = await setup(t);
  const db = new DatabaseSync(file);
  db.prepare("INSERT INTO owner VALUES(1,?,?)").run(process.pid, "stale");
  db.close();
  const next = open();
  try {
    assert.deepEqual(next.state.read(), before);
    assert.throws(open, /WRITER_BUSY/);
  } finally {
    next.close();
  }
});
test("nested recovered reports accept a native path refresh without allowing relocation", async (t) => {
  const { open, libraryRoot } = await setup(t);
  const store = open();
  try {
    const report = seed.incoming.report,
      bytes = Buffer.from(seed.incoming.document.base64, "base64");
    const target = path.join(libraryRoot, "unit", "qa.pdf");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    const cat = createCatalog(
      () => libraryRoot,
      () => store.catalog,
    );
    const item = { reportId: report.id, report, target, bytes };
    cat.save(item);
    const [record] = store.catalog.entries();
    const entry = JSON.parse(record.bytes);
    const key = record.name.slice(0, -5);
    store.catalog.put(key, { ...entry, path: "unit/qa.pdf" });
    cat.save(item);
    assert.equal(JSON.parse(store.catalog.entries()[0].bytes).path, "unit/qa.pdf");
    assert.throws(() => store.catalog.put(key, { ...entry, path: "unit/other.pdf" }), /IMMUTABLE/);
  } finally {
    store.close();
  }
});
for (const phase of ["absent", "complete", "partial"])
  test("pending PDF on reopen: " + phase, async (t) => {
    const { open, libraryRoot } = await setup(t);
    let store = open();
    const report = structuredClone(seed.incoming.report),
      bytes = Buffer.from(seed.incoming.document.base64, "base64");
    const target = path.join(libraryRoot, "unit", "qa.pdf");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const cat = createCatalog(
      () => libraryRoot,
      () => store.catalog,
    );
    const item = { reportId: report.id, report, target, bytes };
    cat.save(item, true);
    assert.equal(store.catalog.pending(), true);
    assert.equal(store.catalog.entries().length, 0);
    if (phase !== "absent")
      fs.writeFileSync(target, phase === "complete" ? bytes : bytes.subarray(0, 8));
    store.close();
    if (phase === "partial") {
      assert.throws(open, /INCOMPLETE_ARCHIVE/);
      assert.deepEqual(fs.readFileSync(target), bytes.subarray(0, 8));
      return;
    }
    store = open();
    try {
      assert.equal(store.catalog.pending(), false);
      assert.equal(store.catalog.entries().length, phase === "complete" ? 1 : 0);
      if (phase === "complete") {
        const reading = report.measurements[0];
        const context = reading.context;
        reading.kv = 120;
        reading.kernel = "Br40d";
        reading.context = "Different position · Br40d";
        assert.throws(() => cat.save(item), /IMMUTABLE/);
        reading.context = context + " · Br40d";
        cat.save(item);
        report.measurements[0].value++;
        assert.throws(() => cat.save(item), /IMMUTABLE/);
        store.close();
        store = open();
        const saved = JSON.parse(store.catalog.entries()[0].bytes).report;
        assert.equal(saved.measurements[0].kv, 120);
        assert.equal(saved.printedStatus, "NOT OK");
      }
    } finally {
      store.close();
    }
  });
