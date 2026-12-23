"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { createCatalog } = require("../../electron/catalog.cjs");
const { createQaState } = require("../../electron/portable-location.cjs");
const { recover } = require("../../electron/library-transfer.cjs");
const seed = require("../sqlite-phase4/synthetic-seed.json");
assert.equal(seed.synthetic, true);
const [action, base, folder, param] = process.argv.slice(2);
assert.ok(path.basename(base).startsWith("ctqa-portable-"));
const hash = (b) => createHash("sha256").update(b).digest("hex");
const expected = path.join(base, "expected.json");
async function prepare() {
  const schema = await import("../../electron/unit-schema.mjs");
  const old = path.join(base, "legacy"),
    library = path.join(old, "QA Library");
  fs.mkdirSync(old);
  const samples = path.join(param === "portable" ? path.dirname(folder) : base, "Sample reports");
  fs.mkdirSync(samples);
  const config = schema.validateConfig({
    ...seed.snapshot.config,
    units: seed.snapshot.config.units.map((u, i) =>
      i === 0
        ? { ...u, color: "#2468ac", dailyHistory:[{before:"2026-12-01",mode:"every"}], dailyPlan: { mode: "weekdays", excluded: ["2026-12-25"] } }
        : i === 1
          ? { ...u, color: "#ed820a" }
          : u,
    ),
    sync: "30",
    sources: [{ ...seed.snapshot.config.sources[0], path: samples }],
    assignments: {},
    identifierMappings: [],
  });
  const native = schema.toSettingsJson(config);
  fs.writeFileSync(path.join(old, "Settings.json"), native, { flag: "wx" });
  const cat = createCatalog(() => library);
  const files = [];
  for (const [i, unit] of config.units.entries()) {
    for (let day = 1; day <= 10; day++) {
      const serial = "SYNTH-" + String(i).padStart(2, "0");
      const date = "2026-12-" + String(day).padStart(2, "0");
      const report = structuredClone(seed.incoming.report);
      const original = Buffer.from(seed.incoming.document.base64, "base64");
      const bytes = Buffer.from(
        original.toString("latin1").replaceAll("SYNTH-P3", serial).replaceAll(report.date, date),
        "latin1",
      );
      assert.equal(original.length, bytes.length);
      const digest = hash(bytes),
        name = date + ".pdf";
      Object.assign(report, {
        date,
        fileName: name,
        id: "report-v2-" + digest,
        contentDigest: digest,
        parserRevision: 2,
      });
      Object.assign(report.identity, { unitId: unit.id, archiveRoot: unit.archiveRoot });
      report.identity.printed[0].value = serial;
      const rel = path.join(unit.archiveRoot, "2026", "12", "Other", name);
      const target = path.join(library, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes, { flag: "wx" });
      cat.save({ reportId: report.id, report, target, bytes });
      files.push({ id: report.id, digest, rel, unit: unit.id });
    }
  }
  assert.equal(new Set(files.map((f) => f.digest)).size, 120);
  for (const alias of ["Synthetic-QA.pdf", "Duplicate_Test.pdf.pdf"]) {
    const copy = path.join(samples, alias);
    fs.copyFileSync(path.join(library, files[0].rel), copy, fs.constants.COPYFILE_EXCL);
    assert.equal(hash(fs.readFileSync(copy)), files[0].digest);
  }
  assert.equal(fs.readdirSync(samples).length, 2);
  const id = files[0].id;
  const values = {
    "qa-settings": JSON.stringify(config),
    "qa-filings": JSON.stringify({ [id]: "Monthly" }),
    "qa-filing-history-v1": JSON.stringify({
      version: 1,
      coverage: "available-since-upgrade",
      entries: [{ id, type: "Monthly", at: 1, note: "Synthetic follow-up" }],
    }),
  };
  createQaState({ programRoot: old, schema, nativeText: () => native }).bootstrap({
    values,
    cacheKey: null,
    journalPending: false,
  });
  const converted = await recover(old, base, schema);
  assert.equal(converted.reports, 120);
  for (const name of ["QA State", "QA Library"])
    fs.cpSync(path.join(converted.target, name), path.join(folder, name), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  const db = new DatabaseSync(path.join(folder, "QA State", "ctqa.sqlite"), { readOnly: true });
  const rootId = JSON.parse(db.prepare("SELECT document FROM state").get().document).rootId;
  db.close();
  fs.writeFileSync(expected, JSON.stringify({ files, rootId, units: config.units, samples }), {
    flag: "wx",
  });
  console.log("Migrated 120 distinct synthetic reports across 12 scanners");
}
function verify() {
  const ref = JSON.parse(fs.readFileSync(expected));
  const db = new DatabaseSync(path.join(folder, "QA State", "ctqa.sqlite"), { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.equal(db.prepare("SELECT count(*) n FROM owner").get().n, 0);
    const doc = JSON.parse(db.prepare("SELECT document FROM state").get().document);
    assert.equal(doc.rootId, ref.rootId);
    assert.deepEqual(JSON.parse(doc.values["qa-settings"]).units, ref.units);
    if (param !== "filed" && path.dirname(ref.samples) !== base) {
      const source = JSON.parse(doc.values["qa-settings"]).sources[0];
      assert.match(source.portableFolderId, /^[a-f0-9]{64}$/);
      assert.equal(source.path, path.join(path.dirname(folder), "Sample reports"));
      if (param === "refreshed") {
        assert.notEqual(source.path[0], ref.samples[0]);
        assert.equal(source.bindingRevision, 2);
        console.log("PASS verified local scanner folder followed the new drive letter");
      }
    }
    const filed = param === "filed";
    assert.deepEqual(
      JSON.parse(doc.values["qa-filings"]),
      filed ? { [ref.files[0].id]: "Monthly" } : {},
    );
    if (filed)
      assert.equal(
        JSON.parse(doc.values["qa-filing-history-v1"]).entries[0].note,
        "Synthetic follow-up",
      );
    assert.equal(JSON.parse(doc.values["qa-filing-history-v1"]).entries.length, filed ? 1 : 0);
    const rows = new Map(
      db
        .prepare("SELECT report_id,payload FROM catalog")
        .all()
        .map((r) => [r.report_id, JSON.parse(r.payload)]),
    );
    assert.equal(rows.size, param === "refreshed" ? 121 : 120);
    if (param === "refreshed") {
      const added = [...rows.values()].find((r) => r.report.date === "2026-12-21");
      assert.equal(added.report.identity.unitId, ref.units[0].id);
      assert.equal(added.report.printedStatus, "NOT OK");
    }
    if (!filed) {
      const occurrences = rows.get(ref.files[0].id).occurrences;
      // A verified letter change creates a new binding revision. Keep evidence
      // of both paths under the same report, exactly once per file per revision.
      const moved = param === "refreshed" && path.dirname(ref.samples) !== base;
      const revisions = moved ? [1, 2] : [1];
      assert.equal(occurrences.length, revisions.length * 2);
      for (const o of occurrences) {
        assert.equal(o.sourceId, seed.snapshot.config.sources[0].id);
        assert.equal(o.unitId, ref.units[0].id);
      }
      for (const revision of revisions) {
        assert.deepEqual(
          occurrences
            .filter((o) => o.bindingRevision === revision)
            .map((o) => o.relativePath)
            .sort(),
          ["Duplicate_Test.pdf.pdf", "Synthetic-QA.pdf"],
        );
      }
      console.log(
        "Verified both renamed source files retained under the single original report ID",
      );
    }
    for (const f of ref.files) {
      const item = rows.get(f.id);
      assert.equal(item.report.identity.unitId, f.unit);
      assert.equal(item.report.printedStatus, "NOT OK");
      assert.deepEqual(item.report.measurements, seed.incoming.report.measurements);
      assert.equal(item.digest, f.digest);
      assert.equal(path.normalize(item.path), f.rel);
      assert.equal(hash(fs.readFileSync(path.join(folder, "QA Library", f.rel))), f.digest);
    }
    console.log(
      "Verified integrity, clean shutdown, stable identity, 12 scanners, 120 report rows, printed limits and exact PDF bytes. Filing:",
      param,
    );
  } finally {
    db.close();
  }
}
async function exercise() {
  const port = Number(param);
  assert.ok(port > 0 && port < 65536);
  const endpoint = "http://127.0.0.1:" + port;
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    const pages = await fetch(endpoint + "/json/list", { signal: AbortSignal.timeout(1000) })
      .then((r) => r.json())
      .catch(() => []);
    page = pages.find((p) => p.type === "page" && p.url.startsWith("ctqa://app/#/"));
    if (!page) await delay(500);
  }
  assert.ok(page, "No app page");
  assert.equal(new URL(page.webSocketDebuggerUrl).host, "127.0.0.1:" + port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const timer = setTimeout(() => {
    console.error("App UI timeout");
    process.exit(1);
  }, 45000);
  try {
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    let id = 0;
    function evaluate(expression) {
      return new Promise((resolve, reject) => {
        ws.onmessage = (e) => {
          const msg = JSON.parse(e.data);
          if (msg.id !== id) return;
          if (msg.error || msg.result.exceptionDetails)
            return reject(Error(JSON.stringify(msg.error || msg.result.exceptionDetails)));
          resolve(msg.result.result.value);
        };
        ws.send(
          JSON.stringify({
            id: ++id,
            method: "Runtime.evaluate",
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      });
    }
    async function until(expr) {
      for (let i = 0; i < 80; i++) {
        if (await evaluate(expr)) return;
        await delay(250);
      }
      console.error(await evaluate("document.body.innerText.slice(0,700)"));
      throw Error("UI did not settle: " + expr);
    }
    await until(
      "window.ctqaPortableEnabled && document.body.innerText.includes('Synthetic scanner 0')",
    );
    await until(
      "JSON.parse(localStorage.getItem('qa-scan-history') || '[]').some(s=>s.found===2 && s.failed===0)",
    );
    assert.equal(await evaluate("window.ctqaDesktop.listCatalog().then(rows=>rows.length)"), 120);
    if (action === "undo") {
      const scan = await evaluate("JSON.parse(localStorage.getItem('qa-scan-history')).at(-1)");
      assert.equal(scan.duplicateReads, 1);
      assert.equal(scan.queuedForReview, 0);
      await evaluate("location.hash='#/monthly'");
      const summaryMenu =
        "[...document.querySelectorAll('summary')].find(s=>s.innerText.trim()==='Print or save a monthly summary')";
      await until("Boolean(" + summaryMenu + ")");
      await evaluate("(" + summaryMenu + ").click()");
      await until("document.body.innerText.includes('Download department PDF')");
      await evaluate(`(() => {
        // The download helper clicks a detached anchor. A document listener
        // cannot catch it and would leave a native Save As dialog open in CI.
        const proto = HTMLAnchorElement.prototype;
        const original = proto.click;
        proto.click = function () {
          if (!this.download.startsWith('CTQA-Department-') || !this.download.endsWith('.pdf'))
            return original.call(this);
          proto.click = original;
          fetch(this.href).then(response=>response.blob()).then(async blob=>{
            const header=await blob.slice(0,5).text();
            document.body.dataset.pdfCheck=header+String(blob.type==='application/pdf' && blob.size>1000);
          });
        };
        [...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Download department PDF').click();
      })()`);
      await until("document.body.dataset.pdfCheck==='%PDF-true'");
      console.log("PASS department PDF from packaged Monthly view");
      await evaluate("location.hash='#/settings'");
      const add =
        "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Add scanner')";
      await until("Boolean((" + add + ") && !(" + add + ").disabled)");
      const zoom = `document.querySelector('select[aria-label="Display size"]')`;
      await until("Boolean(" + zoom + ")");
      const originalWidth = await evaluate("innerWidth");
      for (const percent of [110, 125, 150, 100]) {
        await evaluate(`(() => {
          const field = ${zoom};
          field.value = "${percent}";
          field.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await until(`localStorage.getItem('qa-display-percent') === '${percent}' &&
          Math.abs(innerWidth - ${originalWidth * 100 / percent}) < 3`);
      }
      console.log("PASS display sizes and reset in packaged Settings");
      await evaluate("(" + add + ").click()");
      await until(`!!document.querySelector('[aria-label="Sample QA PDF"]')`);
      await evaluate(`(()=>{
        const file=new File([Uint8Array.from(atob(${JSON.stringify(seed.incoming.document.base64)}),c=>c.charCodeAt(0))],"misleading-xcite.pdf",{type:"application/pdf"});
        const data=new DataTransfer(); data.items.add(file);
        const input=document.querySelector('[aria-label="Sample QA PDF"]');
        input.files=data.files;
        input.dispatchEvent(new Event("change",{bubbles:true}));
      })()`);
      await until("document.body.innerText.includes('Detected SOMATOM Drive')");
      assert.equal(await evaluate("window.ctqaDesktop.listCatalog().then(rows=>rows.length)"), 120);
      await evaluate(
        "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Cancel changes').click()",
      );
      await until("!document.body.innerText.includes('Unsaved settings changes')");
      console.log(
        "Verified local PDF detection without import, draft cancel and distinct scan counts",
      );
    }
    await evaluate("location.hash='#/review'");
    await until("document.body.innerText.toLowerCase().includes('printed not ok')");
    const button =
      "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Undo last filing')";
    if (action === "undo") {
      await until("Boolean((" + button + ")&&!(" + button + ").disabled)");
      await evaluate("(" + button + ").click()");
    }
    await until(
      "!(" +
        button +
        ") && JSON.parse(localStorage.getItem('qa-filing-history-v1')).entries.length===0",
    );
    console.log("Packaged Review showed synthetic NOT OK reports. Verified", action);
    if (action === "reopen") {
      const unit = seed.snapshot.config.units[0].id;
      await evaluate(`location.hash='#/reports?unit=${unit}&view=calendar&month=2026-12'`);
      const cell = `document.querySelector('[data-day-cell][aria-label^="2026-12-21"]')`;
      await until("!!" + cell);
      const before = await evaluate(cell + ".ariaLabel");
      const ref = JSON.parse(fs.readFileSync(expected));
      const incoming = path.join(
        path.dirname(ref.samples) === base ? base : path.dirname(folder),
        "Sample reports",
        "Incoming",
      );
      fs.mkdirSync(incoming, { recursive: true });
      const pdf = path.join(incoming, "New.PDF");
      const data = Buffer.from(seed.incoming.document.base64, "base64");
      fs.writeFileSync(
        pdf,
        Buffer.from(data.toString("latin1").replaceAll("SYNTH-P3", "SYNTH-00"), "latin1"),
        { flag: "wx" },
      );
      try {
        await until("window.ctqaDesktop.listCatalog().then(rows=>rows.length===121)");
        await until(cell + ".ariaLabel !== " + JSON.stringify(before));
        assert.match(await evaluate(cell + ".ariaLabel"), /Other report alert|Latest Daily/);
        await until("JSON.parse(localStorage.getItem('qa-scan-history')).at(-1).found===3");
        console.log("PASS new nested local PDF appeared on the open calendar automatically");
      } finally {
        fs.unlinkSync(pdf);
      }
    }
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}
(async () => {
  if (action === "prepare") await prepare();
  else if (action === "verify") verify();
  else if (["undo", "reopen"].includes(action)) await exercise();
  else throw Error("Unexpected test action");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
