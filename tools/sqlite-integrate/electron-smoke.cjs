// Test driver around the actual app; storage selection belongs entirely to production main.
const fs = require("node:fs"),
  path = require("node:path");
const { app, session, dialog, shell } = require("electron");
const root = __dirname,
  profile = path.join(root, "smoke-profile"),
  phase = process.env.CTQA_SQLITE_PHASE ?? "write";
if (!/^ctqa-p5-/.test(path.basename(path.dirname(root)))) throw Error("NOT_DISPOSABLE_APP");
fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", path.join(profile, "chromium-session"));
app.disableHardwareAcceleration();
for (const flag of [
  "disable-background-networking",
  "disable-component-update",
  "disable-sync",
  "no-first-run",
])
  app.commandLine.appendSwitch(flag);
const assert = require("node:assert/strict");
const evidence = {
  pid: process.pid,
  phase,
  runtime: process.versions,
  packaged: app.isPackaged,
  errors: [],
  events: [],
};
let running = false,
  ending = false,
  activeWindow;
const output = () =>
  fs.writeFileSync(path.join(root, `electron-${phase}.json`), JSON.stringify(evidence, null, 2));
function fail(error) {
  if (ending) return;
  ending = true;
  evidence.errors.push({ code: error?.code ?? "SMOKE", message: String(error?.message ?? error) });
  output();
  app.exit(2);
}
dialog.showErrorBox = (title, message) => fail(Error(title + ":" + message));
shell.openExternal = async () => {
  throw Error("NO_EXTERNAL");
};
shell.openPath = async () => {
  throw Error("NO_PATH_OPEN");
};
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((d, cb) =>
    cb({
      cancel: !["ctqa:", "blob:", "data:", "devtools:", "chrome:"].includes(
        new URL(d.url).protocol,
      ),
    }),
  );
  session.defaultSession.on("will-download", (_e, item) => {
    item.setSavePath(path.join(profile, "synthetic-export.zip"));
    item.once("done", (_event, state) => {
      evidence.download = { state, bytes: item.getReceivedBytes() };
    });
  });
});
async function wait(win, expression, predicate, limit = 200) {
  for (let i = 0; i < limit; i++) {
    const value = await win.webContents.executeJavaScript(expression);
    if (predicate(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("WAIT_TIMEOUT:" + expression.slice(0, 100));
}
async function route(win, name) {
  await win.webContents.executeJavaScript(`location.hash=${JSON.stringify("#/" + name)}`);
  await new Promise((r) => setTimeout(r, 350));
}
app.on("browser-window-created", (_event, win) => {
  activeWindow = win;
  win.hide();
  win.webContents.on("did-finish-load", async () => {
    if (running || !win.webContents.getURL().startsWith("ctqa://app/#/")) return;
    running = true;
    try {
      await wait(
        win,
        "({enabled:window.ctqaPortableEnabled,settings:localStorage.getItem('qa-settings'),text:document.body.innerText})",
        (v) => v.enabled && v.settings && v.text.includes("Today"),
      );
      const seed = JSON.parse(
          fs.readFileSync(path.join(root, "tools/sqlite-phase4/synthetic-seed.json")),
        ),
        schema = await import("./electron/unit-schema.mjs");
      const config = schema.validateConfig({
        schemaVersion: 3,
        units: seed.snapshot.config.units,
        sources: [],
        assignments: {},
        identifierMappings: [],
        dueDay: 10,
        days: "every",
        sync: "launch",
      });
      if (phase === "write") {
        const native = schema.toSettingsJson(config);
        await win.webContents.executeJavaScript(
          `(async()=>{const b=window.ctqaDesktop;const s=b.readQaState({values:{},journalPending:false,cacheKey:null});const old=await b.readSettings();await b.compareSettings(old,${JSON.stringify(native)});b.compareQaState(s.token,{...s.values,'qa-settings':${JSON.stringify(JSON.stringify(config))}});})()`,
        );
        const loaded = new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
        win.webContents.reload();
        await loaded;
        await wait(
          win,
          "JSON.parse(localStorage.getItem('qa-settings')??'null')?.units?.length",
          (n) => n === 12,
        );
        await route(win, "reports");
        await win.webContents.executeJavaScript(
          `(()=>{const select=document.querySelector('[aria-label="Scanner for opened PDFs"]');select.value=${JSON.stringify(config.units[0].id)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`,
        );
        const upload = `(()=>{const bytes=Uint8Array.from(atob(${JSON.stringify(seed.incoming.document.base64)}),c=>c.charCodeAt(0));const file=new File([bytes],'normal-runtime-synthetic.pdf',{type:'application/pdf'});const dt=new DataTransfer();dt.items.add(file);const input=document.querySelector('input[type=file]');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`;
        async function importPdf() {
          await win.webContents.executeJavaScript(upload);
          const state = await wait(
            win,
            "(async()=>({rows:await window.ctqaDesktop.listCatalog(),dialog:!!document.querySelector('[aria-label=\"Scanner for this PDF\"]')}))()",
            (v) => v.dialog || v.rows.length === 1,
          );
          if (state.dialog) {
            await win.webContents.executeJavaScript(
              `(()=>{const s=document.querySelector('[aria-label="Scanner for this PDF"]');s.value=${JSON.stringify(config.units[0].id)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
            );
            await wait(
              win,
              "[...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='Use scanner for this report'&&!b.disabled)",
              Boolean,
            );
            await win.webContents.executeJavaScript(
              "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Use scanner for this report').click()",
            );
          }
          await wait(win, "window.ctqaDesktop.listCatalog()", (rows) => rows.length === 1);
        }
        await importPdf();
        const rows = await win.webContents.executeJavaScript("window.ctqaDesktop.listCatalog()");
        if (rows[0].printedStatus !== "NOT OK" || rows[0].measurements.length !== 2)
          throw Error("PRINTED_PARITY");
        evidence.imported = {
          id: rows[0].id,
          digest: rows[0].contentDigest,
          readings: rows[0].measurements,
          printedStatus: rows[0].printedStatus,
        };
        await importPdf();
        await new Promise((r) => setTimeout(r, 600));
        if (
          (await win.webContents.executeJavaScript("window.ctqaDesktop.listCatalog()")).length !== 1
        )
          throw Error("DUPLICATE_REPORT");
      }
      await route(win, "review");
      const undoButton = `[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Undo last filing')`;
      const readFiling = `({filings:JSON.parse(localStorage.getItem('qa-filings')??'{}'),history:JSON.parse(localStorage.getItem('qa-filing-history-v1')??'null')})`;
      const monthly = () =>
        wait(
          win,
          "document.body.innerText",
          (text) => text.includes("Filed as Monthly") && text.includes("Printed NOT OK"),
        );
      if (phase === "write") {
        await monthly();
        await wait(
          win,
          `[...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='Change filing'&&!b.disabled)`,
          Boolean,
        );
        // Review intentionally ignores keys outside its focused keyboard region.
        const handled = await win.webContents.executeJavaScript(`(()=>{
          const area=document.querySelector('[aria-label="Review keyboard area"]');
          area.focus();
          return document.activeElement===area && !area.dispatchEvent(new KeyboardEvent('keydown',{key:'o',bubbles:true,cancelable:true}));
        })()`);
        assert.equal(handled, true, "Review shortcut was not accepted");
      }
      if (phase !== "verify") {
        await wait(win, `Boolean((${undoButton}) && !(${undoButton}).disabled)`, Boolean);
        const filed = await win.webContents.executeJavaScript(readFiling);
        const original =
          phase === "write"
            ? evidence
            : JSON.parse(fs.readFileSync(path.join(root, "electron-write.json")));
        assert.deepEqual(filed.filings, { [original.imported.id]: "Other" });
        assert.equal(filed.history.entries.length, 1);
        assert.equal(filed.history.entries[0].id, original.imported.id);
        assert.equal(filed.history.entries[0].type, "Other");
        if (phase !== "write") assert.deepEqual(filed, original.filed);
        evidence.filed = filed;
      }
      if (phase === "undo") {
        await win.webContents.executeJavaScript(`(${undoButton}).click()`);
      }
      const undone = phase === "undo" || phase === "verify";
      if (undone) {
        await monthly();
        await wait(win, `!(${undoButton})`, Boolean);
        const restored = await win.webContents.executeJavaScript(readFiling);
        assert.deepEqual(restored.filings, {});
        assert.deepEqual(restored.history.entries, []);
        evidence.restored = restored;
        if (phase === "verify")
          assert.deepEqual(
            restored,
            JSON.parse(fs.readFileSync(path.join(root, "electron-undo.json"))).restored,
          );
      }
      evidence.persisted = await win.webContents.executeJavaScript(
        `(async()=>({units:JSON.parse(localStorage.getItem('qa-settings')).units.length,filings:JSON.parse(localStorage.getItem('qa-filings')??'{}'),history:JSON.parse(localStorage.getItem('qa-filing-history-v1')??'null'),reports:await window.ctqaDesktop.listCatalog(),sqliteHydrated:window.ctqaPortableEnabled===true}))()`,
      );
      if (
        evidence.persisted.units !== 12 ||
        evidence.persisted.reports.length !== 1 ||
        !evidence.persisted.sqliteHydrated ||
        evidence.persisted.history?.entries?.length !== (undone ? 0 : 1)
      )
        throw Error("REOPEN_PARITY");
      if (phase !== "write") {
        const first = JSON.parse(fs.readFileSync(path.join(root, "electron-write.json")));
        assert.deepEqual(evidence.persisted.reports, first.persisted.reports);
      }
      if (phase === "read") {
        await route(win, "exports");
        await win.webContents.executeJavaScript(
          "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Download ZIP').click()",
        );
        for (let i = 0; i < 200 && !evidence.download; i++)
          await new Promise((r) => setTimeout(r, 100));
        if (evidence.download?.state !== "completed") throw Error("EXPORT_INCOMPLETE");
        // Only the operating-system chooser is stubbed. Exercise the real desktop bridge.
        const destination = path.join(root, "synthetic-transfers");
        fs.mkdirSync(destination);
        const choices = [destination];
        dialog.showOpenDialog = async () => {
          assert.ok(choices.length);
          return { canceled: false, filePaths: [choices.shift()] };
        };
        const saved = await win.webContents.executeJavaScript(`(async()=>{
          const bridge=window.ctqaDesktop;
          await bridge.chooseBackupDestination();
          return bridge.writeOffsiteBackup("{}");
        })()`);
        assert.equal(path.dirname(saved), destination);
        choices.push(saved, destination);
        const recovered = await win.webContents.executeJavaScript(
          "window.ctqaDesktop.recoverLibrary()",
        );
        assert.equal(recovered.reports, 1);
        assert.equal(path.dirname(recovered.target), destination);
        assert.equal(recovered.backup, saved);
        evidence.recovered = path.basename(recovered.target);
        assert.equal(choices.length, 0);
      }
      evidence.events.push("normal-app-quit-requested");
      ending = true;
      output();
      app.quit();
    } catch (error) {
      try {
        evidence.failureUi = await win.webContents.executeJavaScript("document.body.innerText");
      } catch {}
      fail(error);
    }
  });
});
app.on("will-quit", () => {
  evidence.events.push("normal-app-will-quit");
  output();
});
setTimeout(() => {
  if (!ending || !evidence.events.includes("normal-app-will-quit"))
    fail(Error("SHUTDOWN_OR_OPERATION_TIMEOUT"));
}, 45000);
require("./electron/main.cjs");
