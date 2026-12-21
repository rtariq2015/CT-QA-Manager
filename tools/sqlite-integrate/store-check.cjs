// Synthetic main-process contract checks; no production dependency points at this file.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { createSqliteStore } = require("../../electron/sqlite-store.cjs");
const { createCatalog } = require("../../electron/catalog.cjs");
(async () => {
  const schema = await import("../../electron/unit-schema.mjs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-sqlite-contract-"));
  const checks = [];
  let store;
  const open = (root) =>
    createSqliteStore({ programRoot: root, libraryRoot: path.join(root, "QA Library"), schema });
  try {
    const root = path.join(temp, "fresh");
    store = open(root);
    const seed = require("../sqlite-phase4/synthetic-seed.json");
    const config = schema.validateConfig({
      ...seed.snapshot.config,
      sources: [],
      assignments: {},
      identifierMappings: [],
    });
    const native = schema.toSettingsJson(config);
    store.native.write(native, null);
    assert.throws(() => store.native.write(native, null), /CONFLICT/);
    let state = store.state.read();
    store.state.write(
      {
        version: 1,
        rootId: state.token.rootId,
        revision: state.token.revision + 1,
        values: {
          ...state.values,
          "qa-settings": JSON.stringify(config),
          "qa-filings": JSON.stringify({ [seed.incoming.report.id]: "Other" }),
        },
      },
      state.token,
    );
    checks.push("native settings CAS and filing state");
    const library = path.join(root, "QA Library");
    fs.mkdirSync(library);
    const bytes = Buffer.from(seed.incoming.document.base64, "base64");
    const target = path.join(library, "synthetic.pdf");
    fs.writeFileSync(target, bytes, { flag: "wx" });
    const catalog = createCatalog(
      () => library,
      () => store.catalog,
    );
    catalog.save({
      reportId: seed.incoming.report.id,
      report: seed.incoming.report,
      target,
      bytes,
    });
    catalog.save({
      reportId: seed.incoming.report.id,
      report: seed.incoming.report,
      target,
      bytes,
    });
    assert.equal(catalog.reports("ctqa://app/").length, 1);
    assert.throws(
      () =>
        catalog.save({
          reportId: seed.incoming.report.id,
          report: { ...seed.incoming.report, printedStatus: "OK" },
          target,
          bytes,
        }),
      /IMMUTABLE/,
    );
    const reopenedRows = catalog.reports("ctqa://app/");
    assert.equal(reopenedRows[0].printedStatus, "NOT OK");
    assert.equal(reopenedRows[0].measurements.length, 2);
    assert.equal(fs.existsSync(path.join(library, ".catalog")), false);
    checks.push("actual catalog adapter duplicate and printed immutable parity without mirror");
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `const m=require(${JSON.stringify(path.resolve(__dirname, "../../electron/sqlite-store.cjs"))});import(${JSON.stringify(require("node:url").pathToFileURL(path.resolve(__dirname, "../../electron/unit-schema.mjs")).href)}).then(schema=>{try{m.createSqliteStore({programRoot:${JSON.stringify(root)},libraryRoot:${JSON.stringify(library)},schema});process.exit(2)}catch(e){if(!e.message.includes('WRITER_BUSY'))throw e}})`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    checks.push("independent live process writer refused");
    store.close();
    store = null;
    // Closed copy is a contract probe, not an online backup implementation.
    const relocated = path.join(temp, "relocated");
    fs.cpSync(root, relocated, { recursive: true, errorOnExist: true, force: false });
    store = open(relocated);
    assert.equal(store.native.read(), native);
    assert.equal(
      JSON.parse(store.state.read().values["qa-filings"])[seed.incoming.report.id],
      "Other",
    );
    assert.deepEqual(
      createCatalog(
        () => path.join(relocated, "QA Library"),
        () => store.catalog,
      )
        .reports("ctqa://app/")
        .map((r) => r.measurements),
      reopenedRows.map((r) => r.measurements),
    );
    assert.equal(
      createHash("sha256")
        .update(fs.readFileSync(path.join(relocated, "QA Library", "synthetic.pdf")))
        .digest("hex"),
      seed.incoming.report.contentDigest,
    );
    store.close();
    store = null;
    checks.push(
      "closed complete copy reopen at different root with PDF digest and metadata parity",
    );
    const legacy = path.join(temp, "legacy");
    fs.mkdirSync(legacy);
    const original = Buffer.from('{"synthetic":"unchanged"}');
    fs.writeFileSync(path.join(legacy, "Settings.json"), original);
    assert.throws(() => open(legacy), /LEGACY_MIGRATION_REQUIRED/);
    assert.deepEqual(fs.readFileSync(path.join(legacy, "Settings.json")), original);
    assert.equal(fs.existsSync(path.join(legacy, "QA State")), false);
    checks.push("legacy refusal preserves bytes and creates no DB");
    const damaged = path.join(temp, "damaged", "QA State");
    fs.mkdirSync(damaged, { recursive: true });
    const corruption = Buffer.from("synthetic invalid database");
    fs.writeFileSync(path.join(damaged, "ctqa.sqlite"), corruption);
    assert.throws(() => open(path.dirname(damaged)));
    assert.deepEqual(fs.readFileSync(path.join(damaged, "ctqa.sqlite")), corruption);
    checks.push("damaged DB refused unchanged");
    console.log(
      JSON.stringify({ passed: checks.length, checks, runtime: process.versions }, null, 2),
    );
  } finally {
    store?.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
