// Electron main process (CommonJS: the project's package.json sets "type": "module",
// so a .js file here would have no __dirname).
//
// The desktop build uses a local protocol so Chromium can load ES modules and keep the
// same storage origin for scanner settings and filing decisions across launches.
const { app, BrowserWindow, dialog, shell, ipcMain, protocol, safeStorage, session } = require("electron");
const { execFile } = require("child_process");
const { createNetUse, networkAccountKey, mappedSharePath, scanNetworkSource } = require("./network-access.cjs");
const path = require("path");
const fs = require("fs");
const { createCatalog } = require("./catalog.cjs");
const { createInboxStore } = require("./inbox.cjs");
const { createFolderScan, setupPreview } = require("./folder-scan.cjs");
// A drive letter and a direct share may point to the same scanner. Resolve
// Windows drive letters to their native paths when checking folder ownership.
const realFolder = require("./real-folder.cjs").createRealFolder(
  process.platform === "win32" ? { realpath: (folder) => fs.promises.realpath(folder) } : {},
);
const { createNetworkLogins } = require("./network-logins.cjs");
const { backupDestination, writeOffsiteBackup } = require("./offsite-backup.cjs");
const { createHash, randomUUID } = require("crypto");

const CLIENT_DIR = path.join(__dirname, "..", "dist", "client");
const APP_SCHEME = "ctqa";
const APP_HOST = "app";
const APP_URL = `${APP_SCHEME}://${APP_HOST}/`;
const portable = require("./portable-location.cjs");
let qaStore, appSession, mainWindow, migrationWindow, qaFailure, desktopSqlite;
// Codes only: messages can contain folder paths or report names.
const failureCode = (error) => error instanceof SyntaxError ? "QA_DATA_UNREADABLE" : /^QA_[A-Z_]+$/.test(error?.message) ? error.message : /^[A-Z][A-Z0-9_]+$/.test(error?.code) ? error.code : "QA_STARTUP_FAILED";
const programRoot = () => app.isPackaged ? path.dirname(process.execPath) : app.getPath("userData");
const qaSetupJournalPath = () => path.join(app.isPackaged ? path.join(programRoot(), "QA State") : app.getPath("userData"), "ctqa-setup-journal.json");
const profileCache = () => path.join(app.getPath("userData"), "QA Profiles", portable.locations(programRoot()).cacheKey);
// A replaced folder at the same path must not reopen or overwrite the old folder's cache.
// Runs before the new document is written, so a failure is retried on the next start.
function setAsideCache() {
  const cache = profileCache();
  if (fs.existsSync(cache)) fs.renameSync(cache, `${cache}.previous-${randomUUID()}`);
}
async function getQaStore() {
  if (!qaStore) {
    const schema = await import("./unit-schema.mjs");
    const root = programRoot();
    qaStore = portable.createQaState({ programRoot: root, schema, database: desktopSqlite?.state,
      nativeText: () => settingsStore.read(), hasLibrary: () => catalog.reports(APP_URL).length > 0, libraryDirectory: libraryRoot,
      pending: () => fs.existsSync(qaSetupJournalPath()) || (!desktopSqlite && !fs.existsSync(path.join(root, "QA State", "qa-state.json")) && fs.existsSync(path.join(app.getPath("userData"), "ctqa-setup-journal.json"))),
      beforeCreate: () => {
        if (!app.isPackaged) return;
        const file = path.join(app.getPath("userData"), "qa-profile-migration.json");
        const value = JSON.stringify({ version: 1, cacheKey: portable.locations(root).cacheKey });
        if (fs.existsSync(file)) { if (fs.readFileSync(file, "utf8") !== value) throw new Error("QA_MIGRATION_SOURCE_BOUND"); }
        else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value, { flag: "wx", mode: 0o600 }); }
        if (fs.readFileSync(file, "utf8") !== value) throw new Error("QA_MIGRATION_READBACK");
        setAsideCache();
      },
    });
  }
  return qaStore;
}

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

async function serveApp(request) {
  let pathname;
  try {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) return new Response("Not found", { status: 404 });
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  if (pathname === "/qa-bootstrap") return new Response("<!doctype html><title>Opening saved QA state</title>", { headers: { "content-type": "text/html" } });
  const saved = /^\/saved-report\/([a-f0-9]{64})\.pdf$/.exec(pathname);
  if (saved) {
    try {
      const pdf = catalog.pdf(saved[1]);
      if (!pdf) return new Response("Saved PDF unavailable", { status: 404 });
      return new Response(await fs.promises.readFile(pdf), {
        headers: { "content-type": "application/pdf", "cache-control": "no-store" },
      });
    } catch {
      return new Response("Saved PDF unavailable", { status: 404 });
    }
  }

  if (pathname === "/") pathname = "/index.html";
  const file = path.resolve(CLIENT_DIR, `.${pathname}`);
  const relative = path.relative(CLIENT_DIR, file);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return new Response("Forbidden", { status: 403 });
  }

  try {
    const body = await fs.promises.readFile(file);
    const contentType = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    return new Response(body, { headers: { "content-type": contentType } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#0b0f14",
    title: "CT QA Manager",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.cjs"),
      ...((app.isPackaged || desktopSqlite) ? { ...(app.isPackaged ? { session: appSession } : {}), additionalArguments: ["--ctqa-portable"] } : {}),
    },
  });

  // Open external links (help, docs) in the system browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (u.startsWith("https://") || u.startsWith("http://")) void shell.openExternal(u);
    const archived = u.startsWith(APP_URL) && /^saved-report\/([a-f0-9]{64})\.pdf$/.exec(u.slice(APP_URL.length));
    if (archived) {
      const pdf = catalog.pdf(archived[1]);
      if (pdf) void shell.openPath(pdf);
    }
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, targetUrl) => {
    event.preventDefault();
    // Links in the prerendered HTML use paths. In the desktop app those routes belong in the hash.
    if (targetUrl.startsWith(APP_URL)) {
      const target = new URL(targetUrl);
      const route = target.pathname === "/" && target.hash.startsWith("#/")
        ? target.hash
        : `#${target.pathname}${target.search}${target.hash}`;
      const next = `${APP_URL}${route}`;
      if (win.webContents.getURL() !== next) void win.loadURL(next);
    }
  });

  const clearFolderScan = () => invalidateRequester(win.webContents);
  win.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) clearFolderScan();
  });
  win.webContents.on("did-navigate", clearFolderScan);
  win.webContents.on("render-process-gone", clearFolderScan);
  win.webContents.on("destroyed", clearFolderScan);
  mainWindow = win;
  win.on("close", (event) => { if (app.isPackaged && !captureShutdownComplete) { event.preventDefault(); app.quit(); } });
  if (app.isPackaged || desktopSqlite) {
    await win.loadURL(`${APP_URL}qa-bootstrap`);
    if (!(await win.webContents.executeJavaScript("window.ctqaPortableEnabled === true"))) throw new Error("QA_BOOTSTRAP_FAILED");
  }
  await win.loadURL(`${APP_URL}#/`);
  return win;
}

let offsiteWrite;
let folderPicker;
let nativeCapture;
const nativeWrites = require("./write-barrier.cjs").createWriteBarrier({
  hasLeases: () => folderScans.size > 0,
  available: () => folderPicker?.assertAvailable(),
});
const setupGuarded = new Set([
  "ctqa:saveSettings", "ctqa:compareSettings", "ctqa:resolveImport",
  "ctqa:startFolderScan", "ctqa:nextFolderBatch", "ctqa:testFolder", "ctqa:mappedSharePath", "ctqa:prepareNetworkFolder", "ctqa:nextPreview",
  "ctqa:saveCopy", "ctqa:saveFailedImport", "ctqa:reviewFailedImport",
  "ctqa:writeOffsiteBackup", "ctqa:recoverLibrary", "ctqa:openLibrary", "ctqa:saveLogin", "ctqa:forgetLogin",
  "ctqa:approveLegacyLogin", "ctqa:chooseBackupDestination", "ctqa:disconnectBackupDestination",
]);
// Opening a scanner folder writes nothing and can wait for a network folder to time out. The
// window saves its state through the same queue, so it would freeze behind these.
const folderOpening = new Set(["ctqa:startFolderScan", "ctqa:testFolder", "ctqa:mappedSharePath", "ctqa:prepareNetworkFolder", "ctqa:nextPreview"]);
const archiveWrites = new Set(["ctqa:saveCopy", "ctqa:saveFailedImport", "ctqa:reviewFailedImport"]);
function handleAppMessage(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !frame.url.startsWith(APP_URL)) {
      throw new Error("Desktop actions are only available in the app window");
    }
    // Ending a scan never waits behind a reservation.
    if (channel === "ctqa:endFolderScan") return handler(event, ...args);
    if (!setupGuarded.has(channel)) {
      if (channel === "ctqa:pickSetupFolder") {
        nativeWrites.assertOpen();
        captureRequester(event);
      }
      return handler(event, ...args);
    }
    folderPicker?.assertAvailable();
    const requester = captureRequester(event);
    return nativeWrites.run(async () => {
      requester.check();
      folderPicker?.assertAvailable();
      if (offsiteWrite && archiveWrites.has(channel)) await offsiteWrite.catch(() => {});
      requester.check();
      const result = await handler(event, ...args);
      // This void acknowledgement has already crossed its durable commit point.
      // A later requester invalidation must not report that commit as failed.
      // Authentication/admission checks above still run before the write.
      if (channel !== "ctqa:reviewFailedImport") requester.check();
      return result;
      },
      { alongside: folderOpening.has(channel) },
    );
  });
}

const checkPortableFolder = (source) => app.isPackaged && process.platform === "win32"
  ? require("./portable-folder.cjs").portableFolder(programRoot(), source)
  : null;
handleAppMessage("ctqa:portableFolder", (_event, source) => checkPortableFolder(source));
const localRefresh = require("./local-refresh.cjs").createLocalRefresh();
const settingsPath = () => path.join(app.isPackaged ? path.dirname(process.execPath) : app.getPath("userData"), "Settings.json");

const settingsStore = require("./settings-store.cjs").createSettingsStore(
  settingsPath,
  async (text) => {
    const schema = await import("./unit-schema.mjs");
    const config = schema.fromSettingsJson(text);
    const previousText = settingsStore.read();
    const portableProjection = (c) => ({ ...c, sources: c.sources.map(({ user: _u, credentialTarget: _c, ...s }) => s) });
    const privacyOnly = app.isPackaged && previousText !== null &&
      schema.toSettingsJson(portableProjection(schema.fromSettingsJson(previousText))) === schema.toSettingsJson(portableProjection(config));
    const folders = config.sources.filter(
      (s) => s.path.trim() && !(privacyOnly && s.kind === "network"),
    );
    const realPaths = await Promise.all(folders.map((s) => realFolder(s.path, { fresh: true })));
    catalog.assertReady();
    const reports = catalog.reports(APP_URL);
    for (const r of reports) {
      schema.validatePrintedIdentity(r.identity, r.scanner, r.pages);
      const a = config.assignments[r.id];
      if (a)
        schema.validateAssignmentEvidence(
          r,
          config.units.find((u) => u.id === a.unitId),
          config.units,
          config.identifierMappings,
        );
    }
    const known = new Map();
    for (const [i, source] of folders.entries()) {
      const real = realPaths[i];
      if (!real) continue;
      for (const [otherPath, previous] of known) {
        if (
          schema.folderPathsOverlap(real, otherPath) &&
          previous.unitId !== source.unitId &&
          !(
            config.units.find((u) => u.id === previous.unitId)?.provisional &&
            config.units.find((u) => u.id === source.unitId)?.provisional
          )
        )
          throw new Error("Known folder ownership overlaps another physical scanner");
      }
      known.set(real, source);
    }
  },
  { ...(app.isPackaged ? { preimageDirectory: () => path.join(app.getPath("userData"), "QA Settings Preimages", portable.locations(programRoot()).cacheKey) } : {}), persistence: () => desktopSqlite?.native ?? null },
);
handleAppMessage("ctqa:readSettings", () => settingsStore.read());
async function saveSettings(next, expected) {
  const schema = await import("./unit-schema.mjs");
  const config = next === null ? null : schema.fromSettingsJson(next);
  await settingsStore.write(next, expected);
  localRefresh.reconcile(config);
}
handleAppMessage("ctqa:saveSettings", (_event, json) => saveSettings(json, settingsStore.read()));
handleAppMessage("ctqa:compareSettings", (_event, expected, next) => saveSettings(next, expected));

// Windows protects saved passwords. The network share and account identify each login.
let machineLogins;
const networkLogins = () => machineLogins ??= createNetworkLogins(
  path.join(app.getPath("userData"), "network-logins.json"),
  path.join(app.getPath("userData"), "logins.json"),
  safeStorage,
);
handleAppMessage("ctqa:loginStatus", (_e, source) => networkLogins().status(source));
const failedNetworkAccounts = new Map();
handleAppMessage("ctqa:forgetLogin", async (event, source) => {
  const request = captureRequester(event);
  await bindingConfig(sourceBinding(source), source, { credentialsOnly: true });
  request.check();
  networkLogins().forget(source);
  failedNetworkAccounts.delete(networkAccountKey(source));
});
handleAppMessage("ctqa:saveLogin", async (event, source, password, remember) => {
  const request = captureRequester(event);
  await bindingConfig(sourceBinding(source), source, { credentialsOnly: true });
  request.check();
  networkLogins().save(source, password, remember);
  failedNetworkAccounts.delete(networkAccountKey(source));
});
handleAppMessage("ctqa:approveLegacyLogin", async (event, source) => {
  const request = captureRequester(event);
  await bindingConfig(sourceBinding(source), source, { credentialsOnly: true });
  request.check();
  return networkLogins().approveLegacy(source);
});

const netUse = createNetUse(execFile);
function folderFailure(source, code, message, nativeCode) {
  return { ok: false, error: `${source.name}: ${message}`, diagnostic: { code, nativeCode } };
}

async function openSourceFolder(source, open, trialPassword, restore = false) {
  let loginResult;
  if (source.enabled === false) return folderFailure(source, "folder-unavailable", "Folder disabled in Settings.");
  try {
    const rawPath = String(source.path || "");
    const p = process.platform === "win32" ? rawPath.trim() : rawPath;
    if (source.kind === "network") {
      const stored = networkLogins().connection(source);
      const { root } = stored;
      if (trialPassword && (!root || !source.user?.trim()))
        return folderFailure(source, "network-login-approval", "Enter a server, share and username.");
      const { status, login } = trialPassword
        ? { status: "trial", login: { user: source.user.trim(), password: trialPassword } }
        : stored;
      if (status === "legacy" || status === "required" || (source.user?.trim() && !login)) {
        return folderFailure(
          source,
          "network-login-approval",
          "Approve or save a login for this network share in Settings.",
        );
      }
      const accountKey = networkAccountKey(source);
      if (login && !trialPassword && failedNetworkAccounts.has(accountKey)) {
        const failure = failedNetworkAccounts.get(accountKey);
        // An operator may have restored this share outside the app. Only
        // reuse a confirmed matching session. Never replay a rejected secret.
        if (![86, 1326].includes(failure.nativeCode) || !login.user ||
            await netUse(root, { user: login.user }, p, true) !== "active")
          return folderFailure(source, failure.code, failure.message, failure.nativeCode);
        loginResult = "active";
      } else {
        // Direct shares can be used even when Explorer cannot restore a drive
        // letter. A typed test password must always take the sign-in path.
        loginResult = await netUse(root, login, (restore || login) && !trialPassword ? p : undefined);
      }
      if (["network-login-failed", "network-login-unknown", "guest-blocked"].includes(loginResult?.code)) {
        const message = loginResult.code === "guest-blocked"
          ? "Windows blocked guest access. Ask IT to verify that the share accepts your named account. Keep guest access disabled."
          : "Sign-in is paused. Check Windows access and update the saved login before retrying.";
        failedNetworkAccounts.set(accountKey, { code: loginResult.code, message, nativeCode: loginResult.nativeCode });
        return folderFailure(source, loginResult.code, message, loginResult.nativeCode);
      }
      if (loginResult?.code === "credential-conflict") return folderFailure(source, loginResult.code,
        loginResult.nativeCode === 1219 ? "Windows is using another account. Ask IT to check the conflicting login." :
        "The drive is busy or reserved. Close files on the drive and check the mapping in Windows.", loginResult.nativeCode);
      if (loginResult?.code) {
        return folderFailure(
          source,
          loginResult.code,
          loginResult.code === "folder-unavailable" ? "Network unavailable or timed out. Check the network and retry." : "Sign-in was refused or could not be classified. Check Windows access or update the saved login before retrying.",
          loginResult.nativeCode,
        );
      }
    }
    return { ok: true, ...(loginResult === "restored" ? { driveRestored: true } : {}), ...(await open(p)) };
  } catch (error) {
    if (error.errno === 1272 || error.code === 1272)
      return folderFailure(source, "guest-blocked", "Windows blocked guest access. Ask IT to verify the approved account for this share.", 1272);
    if (error.code === "source-unsafe")
      return folderFailure(
        source,
        error.code,
        "The folder's filesystem identity or containment could not be verified. Scanning was stopped without importing files.",
      );
    if (error.code === "folder-limit") return folderFailure(source, error.code, error.message);
    const code =
      loginResult?.code === "credential-conflict"
        ? "credential-conflict"
        : error.code === "EACCES" || error.code === "EPERM"
          ? "folder-access-denied"
          : error.code === "ENOENT" || error.code === "ENOTDIR"
            ? "folder-not-found"
            : "folder-unavailable";
    const nativeCode =
      loginResult?.nativeCode ?? (Number.isInteger(error.errno) ? error.errno : undefined);
    const message =
      code === "credential-conflict"
        ? "Windows already has a connection using a different account."
        : code === "folder-access-denied"
          ? "Access to the folder was denied."
          : code === "folder-not-found"
            ? "The folder or drive could not be found."
            : "The folder could not be opened.";
    return folderFailure(source, code, message, nativeCode);
  }
}

async function bindingConfig(binding = {}, suppliedSource, { fresh = false, credentialsOnly = false, beforeLogin = false } = {}) {
  if (suppliedSource && (!binding.sourceId || !binding.unitId || !binding.bindingRevision))
    throw new Error(
      "A persisted source ID, unit and revision are required before native folder access",
    );
  const text = settingsStore.read();
  if (!text) throw new Error("Settings migration is incomplete");
  if (
    binding.relativePath !== undefined &&
    (typeof binding.relativePath !== "string" ||
      /^(?:[\\/]|[a-z]:)/i.test(binding.relativePath) ||
      binding.relativePath.split(/[\\/]/).includes(".."))
  )
    throw new Error("Invalid relative source path");
  const schema = await import("./unit-schema.mjs");
  if (settingsStore.read() !== text) throw new Error("Settings changed during binding validation");
  const config = schema.fromSettingsJson(text);
  Object.defineProperties(config, {
    nativeSnapshot: { value: text },
    validateEvidence: { value: schema.validateAssignmentEvidence },
  });
  if (binding.sourceId) {
    const source = config.sources.find((s) => s.id === binding.sourceId);
    const unit = config.units.find((u) => u.id === source?.unitId);
    if (
      !source ||
      source.enabled === false ||
      !unit ||
      unit.retired ||
      source.unitId !== binding.unitId ||
      source.bindingRevision !== binding.bindingRevision
    )
      throw new Error("Source binding changed; operation discarded");
    if (
      suppliedSource &&
      (schema.folderPathKey(source.path) !== schema.folderPathKey(suppliedSource.path) ||
        source.kind !== suppliedSource.kind)
    )
      throw new Error("Source folder changed; operation discarded");
    // A login may need replacing while its server is offline. Keep the saved
    // binding checks above. Only actual file operations resolve physical aliases.
    if (credentialsOnly) {
      if (source.kind !== "network" || source.name !== suppliedSource.name)
        throw new Error("Network folder settings changed");
      return config;
    }
    if (source.portableFolderId) {
      const verified = await checkPortableFolder(source);
      if (!verified || verified.path !== source.path || (suppliedSource && suppliedSource.path !== source.path))
        throw new Error("Portable folder changed. Choose the scanner folder again in Settings.");
    }
    const others = config.sources.filter((s) => s.unitId !== source.unitId && s.path.trim());
    // realpath can initiate an SMB session with the default Windows identity.
    // Validate the binding first, then resolve aliases after authentication and
    // before enumeration. The post-enumeration check still guards against races.
    if (beforeLogin && process.platform === "win32" && source.kind === "network") {
      if (others.some((other) => schema.folderPathsOverlap(other.path, source.path)))
        throw new Error("Legacy folder ownership is ambiguous; explicitly link or resolve it before scanning");
      return config;
    }
    const [actual, ...otherPaths] = await Promise.all([
      realFolder(source.path, { fresh: true }),
      ...others.map((other) => realFolder(other.path, { fresh })),
    ]);
    if (settingsStore.read() !== text)
      throw new Error("Settings changed during binding validation");
    for (const [i, other] of others.entries()) {
      const alias = actual && otherPaths[i] && schema.folderPathsOverlap(otherPaths[i], actual);
      if (schema.folderPathsOverlap(other.path, source.path) || alias)
        throw new Error(
          "Legacy folder ownership is ambiguous; explicitly link or resolve it before scanning",
        );
    }
  } else if (
    binding.unitId &&
    !config.units.some((u) => u.id === binding.unitId && !u.retired && !u.provisional)
  )
    throw new Error("Physical scanner is unavailable");
  return config;
}
const sourceBinding = (source) => ({
  sourceId: source.id,
  unitId: source.unitId,
  bindingRevision: source.bindingRevision,
});
const folderScans = new Map();
const offeredReports = new Set();
const requesterEpochs = new WeakMap();
const requestContexts = new WeakMap();
function invalidateRequester(owner) {
  localRefresh.dispose(owner);
  const previous = requesterEpochs.get(owner);
  requesterEpochs.delete(owner);
  if (previous && typeof nativeCapture !== "undefined")
    void nativeCapture?.revokeRequester(previous).catch(() => {});
  folderScans.delete(owner);
}
function captureRequester(event) {
  const captured = requestContexts.get(event);
  if (captured) {
    captured.check();
    return captured;
  }
  const owner = event.sender,
    frame = event.senderFrame;
  let current = requesterEpochs.get(owner);
  if (!current || current.frame !== frame) {
    current = {
      frame,
      check: () => {
        if (
          requesterEpochs.get(owner) !== current ||
          (owner.mainFrame && owner.mainFrame !== frame)
        )
          throw new Error("App requester changed; delayed operation discarded");
      },
    };
    requesterEpochs.set(owner, current);
  }
  current.check();
  requestContexts.set(event, current);
  return current;
}
handleAppMessage("ctqa:testFolder", async (_e, source, trialPassword) => {
  const requester = captureRequester(_e);
  const binding = sourceBinding(source);
  await bindingConfig(binding, source, { beforeLogin: true });
  requester.check();
  const result = await openSourceFolder(source, async (p) => {
    if (process.platform === "win32" && source.kind === "network") {
      await bindingConfig(binding, source, { fresh: true });
      requester.check();
    }
    await fs.promises.readdir(p);
  }, trialPassword, source.kind === "network" && !trialPassword && /^[a-z]:[\\/]/i.test(source.path.trim()));
  requester.check();
  if (!result.ok) return result;
  await bindingConfig(binding, source, { fresh: true });
  requester.check();
  return result;
});
handleAppMessage("ctqa:mappedSharePath", async (event, source) => {
  const requester = captureRequester(event);
  const cfg = await bindingConfig(sourceBinding(source), source, { credentialsOnly: true });
  requester.check();
  const saved = cfg.sources.find((s) => s.id === source.id);
  const result = await mappedSharePath(execFile, saved);
  requester.check();
  if (settingsStore.read() !== cfg.nativeSnapshot) throw new Error("Settings changed during drive check");
  return result;
});
// Multi-folder scans resolve aliases across every unit, including from a
// local folder. Establish the selected Windows sessions before those checks.
// Success here never grants file access or marks a scanner as connected.
handleAppMessage("ctqa:prepareNetworkFolder", async (event, source) => {
  const requester = captureRequester(event);
  if (source.kind !== "network") throw new Error("Network folder required");
  const binding = sourceBinding(source);
  const cfg = await bindingConfig(binding, source, { beforeLogin: true });
  requester.check();
  const saved = scanNetworkSource(cfg, binding, source, Boolean(app.isPackaged || desktopSqlite));
  const result = await openSourceFolder(saved, async () => ({}), undefined, true);
  requester.check();
  if (settingsStore.read() !== cfg.nativeSnapshot) throw new Error("Settings changed during connection");
  return result;
});
handleAppMessage("ctqa:startFolderScan", async (event, source, restoreDrive) => {
  const requester = captureRequester(event);
  const binding = sourceBinding(source);
  const initialConfig = await bindingConfig(binding, source, { beforeLogin: true });
  requester.check();
  if (source.kind === "network") source = scanNetworkSource(initialConfig, binding, source, Boolean(app.isPackaged || desktopSqlite));
  const owner = event.sender;
  const previous = folderScans.get(owner);
  if (previous?.frame === event.senderFrame)
    return folderFailure(source, "folder-busy", "Another folder scan is running.");
  const state = {
    id: randomUUID(),
    frame: event.senderFrame,
    requester,
    reading: false,
    binding,
    source: { ...source },
  };
  folderScans.set(owner, state);
  // A saved report that names no scanner is offered once per start and settings version, so one
  // that cannot be placed is not read again on every scan.
  const offerUnplaced = (fingerprint, status) => {
    if (status?.state !== "verified") return status;
    const { config } = state;
    const unplacedReportId = catalog.unplacedReport(status.reportIds, config.assignments);
    if (!unplacedReportId) return status;
    const key = createHash("sha256")
      .update(JSON.stringify([binding, fingerprint, config.nativeSnapshot]))
      .digest("hex");
    if (offeredReports.has(key)) return status;
    offeredReports.add(key);
    return { ...status, unplacedReportId };
  };
  let delivered = false;
  try {
    const result = await openSourceFolder(source, async (p) => {
      if (process.platform === "win32" && source.kind === "network") {
        await bindingConfig(binding, source, { fresh: true });
        requester.check();
      }
      let changes;
      if (process.platform === "win32" && source.kind === "local") {
        requester.check();
        changes = localRefresh.observe(owner, initialConfig, binding.sourceId, libraryRoot(), (id, revision, available) => {
          requester.check();
          owner.send("ctqa:localChange", id, revision, available);
        });
      }
      const known = catalog.knownPaths?.();
      state.scan = await createFolderScan(
        p,
        (fingerprint) =>
          offerUnplaced(fingerprint, catalog.scopedSourceStatus(fingerprint, binding)),
        (fingerprint, bytes, relativePath) => {
          if (settingsStore.read() !== state.config.nativeSnapshot)
            throw new Error("Settings changed while reading this folder");
          const status = catalog.linkSavedSource({
            source: fingerprint,
            bytes,
            binding: { ...binding, relativePath },
            config: state.config,
            validateEvidence: state.config.validateEvidence,
          });
          return offerUnplaced(fingerprint, status);
        },
        (file, relative) => changes?.has(relative.toLowerCase()) ? 0 : known?.(file) ? 2 : 1,
        known,
      );
      requester.check();
      // Two scanners must not share a folder. The login above can bring another scanner's folder
      // back, so wait for a new answer from every folder before any PDF is read.
      await bindingConfig(binding, source, { fresh: true });
      requester.check();
      return { id: state.id, total: state.scan.total };
    }, undefined, restoreDrive === true && source.kind === "network");
    requester.check();
    delivered = result.ok === true;
    return result;
  } finally {
    if (!delivered && folderScans.get(owner) === state) folderScans.delete(owner);
  }
});
handleAppMessage("ctqa:nextFolderBatch", async (event, id) => {
  const state = folderScans.get(event.sender);
  if (!state?.scan || state.id !== id || state.frame !== event.senderFrame || state.reading)
    throw new Error("Folder scan is unavailable");
  state.requester.check();
  state.reading = true;
  try {
    state.config = await bindingConfig(state.binding, state.source);
    state.requester.check();
    const result = await state.scan.next();
    state.requester.check();
    await bindingConfig(state.binding, state.source);
    state.requester.check();
    return result;
  } finally {
    state.reading = false;
  }
});
handleAppMessage("ctqa:endFolderScan", (event, id) => {
  const state = folderScans.get(event.sender);
  if (state?.id === id && state.frame === event.senderFrame) folderScans.delete(event.sender);
});

// Backup copies of every PDF read, organized Scanner/Year/Month/Type, next to the program.
const libraryRoot = () => app.isPackaged
  ? path.join(path.dirname(process.execPath), "QA Library")
  : path.join(app.getPath("userData"), "QA Library");
const catalog = createCatalog(libraryRoot, () => desktopSqlite?.catalog ?? null);
folderPicker = require("./folder-picker.cjs").createFolderPicker({
  journalPath: qaSetupJournalPath,
  picker: async () => {
    const result = await dialog.showOpenDialog({
      title: "Choose setup folder",
      defaultPath: app.getPath("desktop"),
      properties: ["openDirectory"],
    });
    return result.canceled ? null : result.filePaths[0];
  },
});
handleAppMessage("ctqa:assertSetupAvailable", () => folderPicker.assertAvailable());
handleAppMessage("ctqa:pickSetupFolder", (e) => folderPicker.pick(captureRequester(e)));
// The renderer cannot supply a path. Each selection belongs only to the requesting frame.
const previews = new WeakMap();
handleAppMessage("ctqa:pickPreview", async (event) => {
  nativeWrites.assertOpen();
  const owner = captureRequester(event);
  previews.delete(owner);
  const selected = await folderPicker.pick(owner);
  if (!selected) return null;
  owner.check();
  nativeWrites.assertOpen();
  const id = randomUUID();
  previews.set(owner, { id, selected });
  return { id, path: selected };
});
handleAppMessage("ctqa:endPreview", (event, id) => {
  const owner = captureRequester(event);
  if (previews.get(owner)?.id === id) previews.delete(owner);
});
handleAppMessage("ctqa:nextPreview", async (event, id) => {
  const owner = captureRequester(event);
  const state = previews.get(owner);
  if (!state || state.id !== id || state.busy) throw Error("PREVIEW_UNAVAILABLE");
  const check = () => {
    owner.check();
    nativeWrites.assertOpen();
    if (previews.get(owner) !== state) throw Error("PREVIEW_EXPIRED");
  };
  state.busy = true;
  try {
    check();
    folderPicker.assertAvailable();
    state.next ??= await setupPreview(state.selected, check);
    const batch = await state.next();
    check();
    folderPicker.assertAvailable();
    if (batch.done) previews.delete(owner);
    return batch;
  } catch {
    if (previews.get(owner) === state) previews.delete(owner);
    throw Error("PREVIEW_UNAVAILABLE");
  } finally {
    state.busy = false;
  }
});
handleAppMessage("ctqa:listCatalog", (_event, digest) => {
  catalog.assertReady();
  return catalog.reports(APP_URL, digest);
});
handleAppMessage("ctqa:resolveImport", async (_event, report, _source, binding) => {
  const config = await bindingConfig(binding);
  const schema = await import("./unit-schema.mjs");
  schema.validatePrintedIdentity(report?.identity, report?.scanner, report?.pages);
  catalog.assertReady();
  catalog.checkIdentities(schema.validatePrintedIdentity);
  if (settingsStore.read() !== config.nativeSnapshot)
    throw new Error("Settings changed before identity decision");
  return catalog.importCandidate(report,config.assignments,APP_URL,_source);
});

const offsiteConfig = () => path.join(app.getPath("userData"), "backup-destination.json");
function savedBackupDestination() {
  try {
    const { folder } = JSON.parse(fs.readFileSync(offsiteConfig(), "utf8"));
    if (typeof folder === "string" && path.isAbsolute(folder)) return folder;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return null;
}

handleAppMessage("ctqa:monthlyPdf", async (event) => {
  const requester = captureRequester(event);
  const url = event.senderFrame.url;
  if (new URL(url).hash.slice(1).split("?")[0] !== "/monthly") throw new Error("Open Monthly first.");
  const pdf = await event.sender.printToPDF({
    pageSize: "Letter", printBackground: true,
    displayHeaderFooter: true, headerTemplate: "<span></span>",
    footerTemplate: '<div style="width:100%;text-align:center;font-size:9px;color:#475569">CT QA Manager &nbsp; · &nbsp; Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
    margins: { top: 0.45, bottom: 0.65, left: 0.48, right: 0.48 }
  });
  requester.check();
  if (event.senderFrame.url !== url) throw new Error("Page changed during export.");
  return pdf;
});
handleAppMessage("ctqa:programSpace", async () => {
  const { bavail, bsize } = await fs.promises.statfs(programRoot());
  const bytes = bavail * bsize;
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
});
handleAppMessage("ctqa:backupDestination", () => savedBackupDestination());
handleAppMessage("ctqa:chooseBackupDestination", async (event) => {
  if (offsiteWrite) throw new Error("Wait for the current backup to finish.");
  let current = null;
  try { current = savedBackupDestination(); }
  catch { /* The picker can replace unreadable destination settings. */ }
  const selection = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: "Choose a private backup folder outside the program folder",
    defaultPath: current ?? app.getPath("home"),
    buttonLabel: "Use as backup destination",
    properties: ["openDirectory", "createDirectory"],
  });
  if (selection.canceled) return current;
  fs.mkdirSync(libraryRoot(), { recursive: true });
  const folder = await backupDestination(selection.filePaths[0], libraryRoot());
  if (offsiteWrite) throw new Error("Wait for the current backup to finish.");
  const file = offsiteConfig();
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ folder }), { flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return folder;
});
handleAppMessage("ctqa:disconnectBackupDestination", () => {
  if (offsiteWrite) throw new Error("Wait for the current backup to finish.");
  fs.rmSync(offsiteConfig(), { force: true });
});
async function recoverLibrary(source) {
  if (!source) {
    const chosen = await dialog.showOpenDialog({
      title: "Choose a closed 5.9.15 program folder or a verified CT QA backup",
      properties: ["openDirectory"],
    });
    if (chosen.canceled) return null;
    source = chosen.filePaths[0];
  }
  const output = await dialog.showOpenDialog({
    title: "Choose where to create a separate library. Existing files will stay in place.",
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: "Create separate copy",
  });
  if (output.canceled) return null;
  const destination = fs.realpathSync(output.filePaths[0]);
  for (const dir of [libraryRoot(), path.join(programRoot(), "QA State")]) {
    const rel = path.relative(dir, destination);
    if (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep))
      throw Error("Choose a location outside the active library and state folders.");
  }
  return require("./library-transfer.cjs").recover(source, destination, await import("./unit-schema.mjs"));
}
handleAppMessage("ctqa:recoverLibrary", () => recoverLibrary());
handleAppMessage("ctqa:writeOffsiteBackup", async (_event, settings) => {
  if (offsiteWrite) throw new Error("A backup is already running.");
  if (settings !== undefined && typeof settings !== "string") throw new Error("Invalid backup settings.");
  const destination = savedBackupDestination();
  if (!destination) throw new Error("Choose a backup folder first.");
  fs.mkdirSync(libraryRoot(), { recursive: true });
  const schema = await import("./unit-schema.mjs");
  offsiteWrite = desktopSqlite && settings !== undefined
    ? require("./library-transfer.cjs").backup(programRoot(), destination, schema, desktopSqlite)
    : writeOffsiteBackup(destination, libraryRoot(), settings);
  try {
    return await offsiteWrite;
  } finally {
    offsiteWrite = undefined;
  }
});
const safePart = (x) => String(x).trim().replace(/[<>:"|?*\\/]/g, "_").replace(/^\.+/, "_").trim() || "_";
function archivePath(rel) {
  return path.join(libraryRoot(), ...rel.split("/").map(safePart));
}

function checkArchiveDirectory(dir) {
  const relative = path.relative(fs.realpathSync(libraryRoot()), fs.realpathSync(dir));
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Archive folder leaves the QA Library");
  }
}

function removePreviousCopies(previous, bytes, reportId) {
  for (const relative of previous) {
    const { dir, name, base } = path.parse(archivePath(relative));
    if (!fs.existsSync(dir)) continue;
    checkArchiveDirectory(dir);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const suffix = entry.name.slice(name.length);
      if (!entry.isFile() || (entry.name !== base &&
          (!entry.name.startsWith(name) || !/^_\d+\.pdf$/i.test(suffix)))) continue;
      const file = path.join(dir, entry.name);
      if (catalog.hasAnotherReference(file, reportId)) continue;
      if (fs.statSync(file).size === bytes.length && fs.readFileSync(file).equals(bytes)) {
        fs.unlinkSync(file);
      }
    }
  }
}

handleAppMessage("ctqa:saveCopy", async (_e, rel, data, previous = [], metadata) => {
  try {
    const config=metadata?.binding?await bindingConfig(metadata.binding):undefined;
    const schema = await import("./unit-schema.mjs");
    schema.validatePrintedIdentity(
      metadata?.report?.identity,
      metadata?.report?.scanner,
      metadata?.report?.pages,
    );
    catalog.assertReady();
    catalog.checkIdentities(schema.validatePrintedIdentity);
    if(config&&settingsStore.read()!==config.nativeSnapshot)throw new Error("Settings changed before archive commit");
    const buf = Buffer.from(data);
    if(metadata?.report?.contentDigest && metadata.report.contentDigest!==createHash("sha256").update(buf).digest("hex"))throw new Error("Report digest does not match PDF bytes");
    const prior=metadata?.reportId&&catalog.fileForReport(metadata.reportId);
    if(prior) {
      if(!fs.readFileSync(prior).equals(buf))throw new Error("Different PDF bytes cannot replace an existing report");
      // Stored native paths are authoritative: identity edits and refresh never relocate them.
      catalog.save({...metadata,target:prior,bytes:buf});
      return {ok:true,path:prior,existed:true,originalUrl:`${APP_URL}saved-report/${createHash("sha256").update(metadata.reportId).digest("hex")}.pdf`};
    }
    if(config&&metadata?.report?.identity?.state==="assigned") {
      const unit=config.units.find(u=>u.id===metadata.report.identity.unitId);
      if(unit&&metadata.report.identity.printed?.some(e=>unit[e.kind]&&unit[e.kind]!==e.value))throw new Error("Printed unit evidence conflicts with current scanner settings");
      if(!unit||unit.model!==metadata.report.scanner||unit.archiveRoot!==metadata.report.identity.archiveRoot||rel.split("/")[0]!==unit.archiveRoot)throw new Error("Archive identity does not match physical scanner");
    }
    const destination = archivePath(rel);
    const { dir, name: stem, ext } = path.parse(destination);
    const alternatives = previous.filter((item) => path.dirname(archivePath(item)) !== dir);
    fs.mkdirSync(dir, { recursive: true });
    checkArchiveDirectory(dir);
    const remember = (target) => {
      if (metadata) {
        try {
          catalog.save({ ...metadata, target, bytes: buf });
        } catch {
          return "PDF saved, but its catalog entry could not be updated";
        }
      }
      return undefined;
    };
    const finishCopy = (file, existed) => {
      const catalogError = remember(file);
      if (catalogError) throw Error(catalogError + ". Reopen the app to check the saved PDF before retrying.");
      removePreviousCopies(alternatives, buf, metadata?.reportId);
      const id = metadata?.reportId;
      const originalUrl = !catalogError && catalog.fileForReport(id)
        ? `${APP_URL}saved-report/${createHash("sha256").update(id).digest("hex")}.pdf`
        : undefined;
      return { ok: true, path: file, existed, catalogError, originalUrl };
    };
    const sameBytes = (file) => {
      const stat = fs.statSync(file);
      return stat.isFile() && stat.size === buf.length && fs.readFileSync(file).equals(buf);
    };
    // A cataloged copy can have a suffix even when its base name is available again.
    const saved = catalog.fileForReport(metadata?.reportId);
    if (saved && !path.relative(fs.realpathSync(dir), path.dirname(saved)) && sameBytes(saved)) {
      return finishCopy(saved, true);
    }
    let target = destination;
    for (let suffix = 2; ; suffix++) {
      if (fs.lstatSync(target, {throwIfNoEntry:false})) {
        if (sameBytes(target)) return finishCopy(target, true);
        target = path.join(dir, `${stem}_${suffix}${ext}`);
        continue;
      }
      if (metadata?.report && desktopSqlite)
        catalog.save({ ...metadata, target, bytes:buf }, true);
      // An exclusive-create race must not redirect the prepared intent.
      {
        const fd = fs.openSync(target, "wx", 0o600);
        try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        break;
      }
    }
    return finishCopy(target, false);
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
const inbox = () => path.join(libraryRoot(), "Review Inbox");
const inboxStore = createInboxStore(inbox, checkArchiveDirectory, (digest) => catalog.hasSavedCopy(digest));
handleAppMessage("ctqa:saveFailedImport", async (_event, name, code, data, binding = {}) => {
  try {
    await bindingConfig(binding);
    return inboxStore.save(name, code, data, binding);
  } catch {
    throw new Error(
      "Could not preserve the failed import. Existing Inbox artifacts were retained.",
    );
  }
});
handleAppMessage("ctqa:listFailedImports", () => inboxStore.list());
handleAppMessage("ctqa:settledFailedImports", (_event, ids) => inboxStore.settled(ids));
handleAppMessage("ctqa:openFailedImport", (_event, id) => inboxStore.open(id));
handleAppMessage("ctqa:reviewFailedImport", (_event, id, token) => {
  try {
    return inboxStore.review(id, token);
  } catch {
    throw new Error("Inbox acknowledgement failed; warning retained. Reload if artifacts changed.");
  }
});

handleAppMessage("ctqa:openLibrary", async () => {
  fs.mkdirSync(libraryRoot(), { recursive: true });
  const err = await shell.openPath(libraryRoot());
  return { ok: !err, path: libraryRoot(), error: err || undefined };
});

nativeCapture = require("./portable-snapshot.cjs").createPortableCapture({
  libraryRoot,
  settingsPath,
  barrier: nativeWrites,
  catalog,
  inbox: inboxStore,
  assertAvailable: async () => folderPicker.assertAvailable(),
  checkRequester: (requester) => requester.check(),
});
const captureCodes = new Set(["CAPTURE_FAILED", "CAPTURE_REQUESTER", "CAPTURE_BUSY", "CAPTURE_READ_BUSY", "CAPTURE_TOKEN", "CAPTURE_MEMBER", "CAPTURE_INCOMPLETE", "CAPTURE_CANCELLED", "CAPTURE_TIMEOUT", "CAPTURE_ADMISSION_TIMEOUT", "CAPTURE_UNVERIFIABLE", "CAPTURE_INVENTORY_BLOCKED", "CAPTURE_FINAL_CHANGED", "CAPTURE_GENERATION_CHANGED", "CAPTURE_MEMBER_CHANGED", "CAPTURE_CLEANUP_UNCERTAIN"]);
async function captureAction(event, kind, action) {
  let requester;
  try {
    requester = captureRequester(event);
    const value = await action(requester);
    return { version: 1, ok: true, nativeDrained: kind === "finish" || kind === "cancel", value };
  } catch (error) {
    let nativeDrained = false;
    try {
      if (requester) { await nativeCapture.revokeRequester(requester); nativeDrained = true; }
    } catch { /* Uncertain ownership remains blocked; no false terminal tag. */ }
    const code = nativeDrained && captureCodes.has(error?.code) ? error.code : nativeDrained ? "CAPTURE_FAILED" : "CAPTURE_CLEANUP_UNCERTAIN";
    return { version: 1, ok: false, nativeDrained, code };
  }
}
// Experimental snapshot capture is not a packaged folder-copy release capability.
if (!app.isPackaged) {
handleAppMessage("ctqa:beginCapture", (event) => captureAction(event, "begin", (owner) => nativeCapture.beginCapture(owner)));
handleAppMessage("ctqa:readCaptureMember", (event, token, epoch, memberId) =>
  captureAction(event, "read", (owner) => nativeCapture.readCaptureMember(owner, token, epoch, memberId)));
handleAppMessage("ctqa:finishCapture", (event, token, epoch, digest) =>
  captureAction(event, "finish", (owner) => nativeCapture.finishCapture(owner, token, epoch, digest)));
handleAppMessage("ctqa:cancelCapture", (event, token, epoch) =>
  captureAction(event, "cancel", (owner) => nativeCapture.cancelCapture(owner, token, epoch)));
}


async function qaMessage(event, kind, args) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || !frame.url.startsWith(APP_URL)) throw new Error("QA_STATE_ORIGIN");
  const requester = captureRequester(event);
  return nativeWrites.run(async () => {
    requester.check();
    const store = await getQaStore();
    requester.check();
    const result = kind === "read" ? store.bootstrap(args[0]) : store.compare(args[0], args[1]);
    requester.check();
    return result;
  });
}
for (const [channel, kind] of [["ctqa:readQaState", "read"], ["ctqa:compareQaState", "compare"]]) {
  handleAppMessage(channel, (event, ...args) => qaMessage(event, kind, args));
  if (typeof ipcMain.on === "function") ipcMain.on(channel, (event, ...args) => {
    qaMessage(event, kind, args).then((value) => { event.returnValue = { ok: true, value }; }, (error) => {
      qaFailure = failureCode(error);
      event.returnValue = { ok: false, code: /^QA_[A-Z_]+$/.test(error.message) ? error.message : "QA_STATE_IO" };
    });
  });
}

// A freshly extracted copy on a PC that already used the program elsewhere. Nothing in
// this folder is at risk, so the person decides; the earlier profile stays untouched.
async function confirmEmptyStart() {
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: "CT QA Manager",
    message: "This copy has no saved reports or settings",
    detail: "CT QA Manager was used on this PC before. Its reports and settings are saved inside that earlier program folder, not in this one.\n\nTo keep using them, choose Close. Then open the earlier folder with its original version of CT QA Manager. If it was deleted, check the Recycle Bin.\n\nStarting with an empty library does not change the earlier folder.",
    buttons: ["Start with an empty library", "Close"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

app.whenReady().then(async () => {
  if (!fs.existsSync(path.join(CLIENT_DIR, "index.html"))) {
    dialog.showErrorBox("CT QA Manager", "The desktop app files are missing. Rebuild the desktop app or re-extract the complete Windows package.");
    app.quit();
    return;
  }
  const schema = await import("./unit-schema.mjs");
  protocol.handle(APP_SCHEME, serveApp);
  if (app.isPackaged && fs.existsSync(settingsPath()) &&
      fs.existsSync(path.join(programRoot(), "QA State", "qa-state.json")) &&
      !fs.existsSync(path.join(programRoot(), "QA State", "ctqa.sqlite"))) {
    const choice = await dialog.showMessageBox({
      type: "question", title: "CT QA Manager", message: "Create a separate 6.0 library?",
      detail: "Close the older program first. This will make a verified backup and a separate converted copy. The original folder stays unchanged. Choose a private location with room for both copies.",
      buttons: ["Create separate copy", "Close"], defaultId: 1, cancelId: 1,
    });
    if (choice.response === 0) {
      const result = await recoverLibrary(programRoot());
      if (result) await dialog.showMessageBox({
        type: "info", message: "Verified " + result.reports + " reports",
        detail: "Copy QA Library and QA State together from " + result.target + " into a fresh, unopened 6.0 program folder. Never replace an existing library. Backup saved in " + result.backup,
      });
    }
    app.quit();
    return;
  }
  // SQLite seeds a document on creation. Check the old profile first so that
  // choosing Close leaves a fresh program folder completely untouched.
  if (app.isPackaged && !fs.existsSync(settingsPath())) {
    const empty = (dir) => !fs.existsSync(dir) ||
      (!fs.lstatSync(dir).isSymbolicLink() && fs.readdirSync(dir).length === 0);
    if (empty(path.join(programRoot(), "QA State")) && empty(libraryRoot())) {
      migrationWindow = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, session: session.defaultSession } });
      await migrationWindow.loadURL(`${APP_URL}qa-bootstrap`);
      const snapshot = await migrationWindow.webContents.executeJavaScript(`(() => { const values = {}; for (const key of ${JSON.stringify(portable.KEYS)}) values[key] = localStorage.getItem(key); return {values, journalPending: Boolean(localStorage.getItem("qa-settings-preimage-v2")), cacheKey: localStorage.getItem("qa-portable-cache-root")}; })()`);
      const profile = app.getPath("userData");
      const priorUse = fs.existsSync(profileCache()) ||
        fs.existsSync(path.join(profile, "qa-profile-migration.json")) ||
        fs.existsSync(path.join(profile, "ctqa-setup-journal.json")) ||
        snapshot.journalPending || snapshot.cacheKey !== null ||
        Object.values(snapshot.values).some((value) => value !== null);
      if (priorUse) {
        if (!(await confirmEmptyStart())) {
          migrationWindow.destroy();
          migrationWindow = undefined;
          app.quit();
          return;
        }
        setAsideCache();
      }
    }
  }
  // The normal app window requires SQLite. Never fall back to JSON.
  desktopSqlite = require("./sqlite-store.cjs").createSqliteStore({ programRoot: programRoot(), libraryRoot: libraryRoot(), schema });
  qaStore = undefined;
  if (app.isPackaged) {
    const store = await getQaStore();
    if (!store.read()) throw new Error("QA_SQLITE_STATE_MISSING");
    const cache = profileCache();
    fs.mkdirSync(cache, { recursive: true });
    appSession = session.fromPath(cache);
    appSession.protocol.handle(APP_SCHEME, serveApp);
  }
  await createWindow();
  migrationWindow?.destroy(); migrationWindow = undefined;
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow().catch(() => dialog.showErrorBox("CT QA Manager", "Saved QA state could not be opened; original data is retained."));
  });
}).catch((error) => {
  migrationWindow?.destroy(); migrationWindow = undefined;
  mainWindow?.destroy(); mainWindow = undefined;
  const code = failureCode(error);
  if (code === "QA_SQLITE_WRITER_BUSY" || qaFailure === "QA_SQLITE_WRITER_BUSY") {
    dialog.showErrorBox("CT QA Manager", "This library is busy. If CT QA Manager is already open, use Folders > Refresh now in that window. Otherwise wait for it to close before reopening. Keep the drive connected and all files in place. (QA_SQLITE_WRITER_BUSY)");
  } else dialog.showErrorBox("CT QA Manager", `The saved reports and settings in this folder could not be verified, so the program did not open. Your existing files were kept.\n\nReason: ${code === "QA_BOOTSTRAP_FAILED" && qaFailure || code}\n\nKeep this folder as it is and include the reason when you report this.`);
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// Shutdown revokes first and waits for owned IO; no false "stopped" claim.
let captureShutdownComplete = false, captureShutdownPending = false;
app.on("before-quit", (event) => {
  if (captureShutdownComplete) return;
  event.preventDefault();
  if (captureShutdownPending) return;
  captureShutdownPending = true;
  void nativeCapture.shutdown().then(async () => {
    if ((app.isPackaged || desktopSqlite) && mainWindow && !mainWindow.isDestroyed()) {
      const flushed = await mainWindow.webContents.executeJavaScript("window.ctqaPrepareShutdown ? window.ctqaPrepareShutdown() : window.ctqaFlushPortableState?.()");
      if (flushed !== true) throw new Error("QA_STATE_SHUTDOWN_PENDING");
      await nativeWrites.drain();
      folderPicker.assertAvailable();
    }
    desktopSqlite?.close();
    captureShutdownComplete = true;
    app.quit();
  }).catch(() => {
    captureShutdownPending = false;
    dialog.showErrorBox("CT QA Manager", "QA state has not finished saving. The program remains open; resolve the storage/recovery error before copying this folder.");
  });
});
