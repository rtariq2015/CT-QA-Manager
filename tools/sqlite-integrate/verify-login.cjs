// Runs only inside a disposable copy of the Windows package on hosted CI.
const { app, safeStorage } = require("electron");
const { createNetworkLogins } = require("./network-logins.cjs");
const { createNetUse } = require("./network-access.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const id = process.env.CTQA_TEST_ID;
if (process.env.GITHUB_ACTIONS !== "true" || !/^qa[0-9a-f]{12}$/.test(id)) app.exit(2);
const dir = path.join(process.env.RUNNER_TEMP, id, "profile");
app.setPath("userData", dir);
app.disableHardwareAcceleration();
app
  .whenReady()
  .then(async () => {
    const file = path.join(dir, "network-logins.json");
    const store = createNetworkLogins(file, path.join(dir, "logins.json"), safeStorage);
    const root = "\\\\127.0.0.1\\" + id;
    const source = {
      name: id,
      kind: "network",
      path: root,
      user: process.env.COMPUTERNAME + "\\" + id,
    };
    const phase = process.env.CTQA_TEST_PHASE;
    if (phase === "save") {
      const secret = process.env.CTQA_FIXTURE;
      delete process.env.CTQA_FIXTURE;
      store.save(source, secret, true);
      if (store.status(source) !== "saved" || fs.readFileSync(file, "utf8").includes(secret))
        return 3;
    } else if (phase === "read") {
      if (process.env.CTQA_FIXTURE) return 4;
      const saved = store.connection(source);
      if (saved.status !== "saved") return 105;
      if (saved.root !== root) return 106;
      fs.writeFileSync(path.join(dir, "decrypted"), "ok");
      const result = await createNetUse(execFile)(root, saved.login);
      if (result !== "ok") return 10000 + (result.nativeCode || 0);
      if (fs.readFileSync(path.join(root, "fixture.txt"), "utf8").trim() !== id) return 7;
      store.forget(source);
    } else if (phase !== "forgotten" || store.connection(source).login) return 8;
    return 0;
  })
  .then(
    (code) => (code ? app.exit(code) : app.quit()),
    () => app.exit(9),
  );
