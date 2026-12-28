// Bridge between the app window and Windows: save a network login and read a scanner folder.
const { contextBridge, ipcRenderer, webFrame } = require("electron");
const captureCodes = new Set(["CAPTURE_FAILED", "CAPTURE_REQUESTER", "CAPTURE_BUSY", "CAPTURE_READ_BUSY", "CAPTURE_TOKEN", "CAPTURE_MEMBER", "CAPTURE_INCOMPLETE", "CAPTURE_CANCELLED", "CAPTURE_TIMEOUT", "CAPTURE_ADMISSION_TIMEOUT", "CAPTURE_UNVERIFIABLE", "CAPTURE_INVENTORY_BLOCKED", "CAPTURE_FINAL_CHANGED", "CAPTURE_GENERATION_CHANGED", "CAPTURE_MEMBER_CHANGED", "CAPTURE_CLEANUP_UNCERTAIN"]);
async function captureInvoke(channel, terminal, ...args) {
  let envelope;
  try { envelope = await ipcRenderer.invoke(channel, ...args); }
  catch { throw new Error("CAPTURE_TRANSPORT"); }
  const keys = envelope && typeof envelope === "object" && !Array.isArray(envelope) ? Object.getOwnPropertyDescriptors(envelope) : {};
  const expected = keys.ok && Object.hasOwn(keys.ok, "value") && keys.ok.value === true ? ["version", "ok", "nativeDrained", "value"] : ["version", "ok", "nativeDrained", "code"];
  if (Reflect.ownKeys(keys).length !== expected.length || !expected.every(k => keys[k] && Object.hasOwn(keys[k], "value")) || envelope.version !== 1 || typeof envelope.ok !== "boolean" || typeof envelope.nativeDrained !== "boolean" ||
      (envelope.ok && envelope.nativeDrained !== terminal) || (!envelope.ok && !captureCodes.has(envelope.code))) throw new Error("CAPTURE_ENVELOPE");
  // Plain data survives contextBridge copying; renderer reconstructs trusted errors.
  return envelope;
}
function qaSync(channel, ...args) {
  if (typeof ipcRenderer.sendSync !== "function") throw new Error("QA_PROTOCOL_UNAVAILABLE");
  const result = ipcRenderer.sendSync(channel, ...args);
  if (!result || typeof result !== "object" || typeof result.ok !== "boolean") throw new Error("QA_STATE_TRANSPORT");
  if (!result.ok) throw new Error(/^QA_[A-Z_]+$/.test(result.code) ? result.code : "QA_STATE_IO");
  const value = result.value;
  if (!value || typeof value.cacheKey !== "string" || !value.values || !value.token ||
      typeof value.token.rootId !== "string" || !Number.isSafeInteger(value.token.revision) || typeof value.token.digest !== "string" || typeof value.token.identity !== "string" ||
      (value.recoveryCommitted !== undefined && typeof value.recoveryCommitted !== "boolean")) throw new Error("QA_STATE_TRANSPORT");
  return value;
}
contextBridge.exposeInMainWorld("ctqaDesktop", {
  setDisplaySize: (percent) => {
    if ([100, 110, 125, 150].includes(percent)) webFrame.setZoomFactor(percent / 100);
  },
  readQaState: (legacy) => qaSync("ctqa:readQaState", legacy),
  compareQaState: (expected, values) => qaSync("ctqa:compareQaState", expected, values),
  // This argument is supplied by main for packaged windows, never by renderer state.
  ...(!process.argv.includes("--ctqa-portable") ? {
  beginCapture: () => captureInvoke("ctqa:beginCapture", false),
  readCaptureMember: (token, epoch, memberId) => captureInvoke("ctqa:readCaptureMember", false, token, epoch, memberId),
  finishCapture: (token, epoch, digest) => captureInvoke("ctqa:finishCapture", true, token, epoch, digest),
  cancelCapture: (token, epoch) => captureInvoke("ctqa:cancelCapture", true, token, epoch),
  } : {}),
  assertSetupAvailable: () => ipcRenderer.invoke("ctqa:assertSetupAvailable"),
  pickPreview: () => ipcRenderer.invoke("ctqa:pickPreview"),
  nextPreview: (id) => ipcRenderer.invoke("ctqa:nextPreview", id),
  endPreview: (id) => ipcRenderer.invoke("ctqa:endPreview", id),
  pickSetupFolder: () => ipcRenderer.invoke("ctqa:pickSetupFolder"),
  saveFailedImport: (name, code, bytes, binding) => ipcRenderer.invoke("ctqa:saveFailedImport", name, code, bytes, binding),
  listFailedImports: () => ipcRenderer.invoke("ctqa:listFailedImports"),
  settledFailedImports: (ids) => ipcRenderer.invoke("ctqa:settledFailedImports", ids),
  openFailedImport: (id) => ipcRenderer.invoke("ctqa:openFailedImport", id),
  reviewFailedImport: (id, token) => ipcRenderer.invoke("ctqa:reviewFailedImport", id, token),
  resolveImport: (report, source, binding) => ipcRenderer.invoke("ctqa:resolveImport", report, source, binding),
  listCatalog: (digest) => ipcRenderer.invoke("ctqa:listCatalog", digest),
  compareSettings: (expected, next) => ipcRenderer.invoke("ctqa:compareSettings", expected, next),
  readSettings: () => ipcRenderer.invoke("ctqa:readSettings"),
  saveSettings: (json) => ipcRenderer.invoke("ctqa:saveSettings", json),
  saveLogin: (source, password, remember) => ipcRenderer.invoke("ctqa:saveLogin", source, password, remember),
  forgetLogin: (source) => ipcRenderer.invoke("ctqa:forgetLogin", source),
  approveLegacyLogin: (source) => ipcRenderer.invoke("ctqa:approveLegacyLogin", source),
  loginStatus: (source) => ipcRenderer.invoke("ctqa:loginStatus", source),
  mappedSharePath: (source) => ipcRenderer.invoke("ctqa:mappedSharePath", source),
  prepareNetworkFolder: (source) => ipcRenderer.invoke("ctqa:prepareNetworkFolder", source),
  saveCopy: (rel, data, previous, metadata) => ipcRenderer.invoke("ctqa:saveCopy", rel, data, previous, metadata),
  openLibrary: () => ipcRenderer.invoke("ctqa:openLibrary"),
  recoverLibrary: () => ipcRenderer.invoke("ctqa:recoverLibrary"),
  monthlyPdf: () => ipcRenderer.invoke("ctqa:monthlyPdf"),
  programSpace: () => ipcRenderer.invoke("ctqa:programSpace"),
  backupDestination: () => ipcRenderer.invoke("ctqa:backupDestination"),
  chooseBackupDestination: () => ipcRenderer.invoke("ctqa:chooseBackupDestination"),
  disconnectBackupDestination: () => ipcRenderer.invoke("ctqa:disconnectBackupDestination"),
  writeOffsiteBackup: (settings) => ipcRenderer.invoke("ctqa:writeOffsiteBackup", settings),
  portableFolder: (source) => ipcRenderer.invoke("ctqa:portableFolder", source),
  onLocalChange: (callback) => {
    const listener = (_event, id, revision, available) => callback(id, revision, available);
    ipcRenderer.on("ctqa:localChange", listener);
    return () => ipcRenderer.removeListener("ctqa:localChange", listener);
  },
  startFolderScan: (source, restoreDrive) => ipcRenderer.invoke("ctqa:startFolderScan", source, restoreDrive === true),
  nextFolderBatch: (id) => ipcRenderer.invoke("ctqa:nextFolderBatch", id),
  endFolderScan: (id) => ipcRenderer.invoke("ctqa:endFolderScan", id),
  testFolder: (source, password) => ipcRenderer.invoke("ctqa:testFolder", source, password),
});

if (process.argv.includes("--ctqa-portable")) {
  if (typeof contextBridge.executeInMainWorld !== "function") throw new Error("QA_PROTOCOL_UNAVAILABLE");
  contextBridge.executeInMainWorld({ func: () => {
    window.ctqaPortableExpected = true;
    if (window.ctqaPortableEnabled) return;
    const keys = ["qa-settings", "qa-filings", "qa-filing-history-v1", "qa-log", "qa-scan-history", "qa-folder-checks", "qa-theme", "qa-compact"];
    const storage = window.localStorage, prototype = Storage.prototype;
    const get = prototype.getItem, set = prototype.setItem, remove = prototype.removeItem, clear = prototype.clear;
    const values = () => Object.fromEntries(keys.map((key) => [key, get.call(storage, key)]));
    const write = (key, value) => value === null ? remove.call(storage, key) : set.call(storage, key, value);
    try {
      const bridge = window.ctqaDesktop, original = values();
      const journal = get.call(storage, "qa-settings-preimage-v2"), pending = journal !== null;
      const recoveryKey = "qa-portable-recovery-v1";
      let binding = pending ? JSON.parse(get.call(storage, recoveryKey) ?? "null") : null;
      let state = bridge.readQaState({ values: original, journalPending: pending, cacheKey: get.call(storage, "qa-portable-cache-root"), ...(pending ? { journal, recovery: binding } : {}) });
      if (pending && get.call(storage, "qa-portable-cache-root") !== state.cacheKey) throw new Error("QA_RECOVERY_CACHE_MISMATCH");
      window.ctqaPortableRecoveryCommitted = state.recoveryCommitted === true;
      if (!pending || state.recoveryCommitted) {
        for (const key of keys) write(key, state.values[key]);
        // These fields never leave this MACHINE-LOCAL cache or grant a connection.
        if (original["qa-settings"] && state.values["qa-settings"] && get.call(storage, "qa-portable-cache-root") === state.cacheKey) {
          const old = JSON.parse(original["qa-settings"]), next = JSON.parse(state.values["qa-settings"]);
          next.sources = next.sources.map((s) => {
            const prior = old.sources?.find((p) => p.id === s.id && p.bindingRevision === s.bindingRevision && p.path === s.path && p.kind === s.kind);
            return prior ? { ...s, ...(prior.user ? { user: prior.user } : {}), ...(prior.credentialTarget ? { credentialTarget: prior.credentialTarget } : {}) } : s;
          });
          write("qa-settings", JSON.stringify(next));
        }
      }
      set.call(storage, "qa-portable-cache-root", state.cacheKey);
      const flush = () => {
        if (get.call(storage, "qa-settings-preimage-v2") !== null) throw new Error("QA_RECOVERY_PENDING");
        const target = values();
        if (binding) { binding.target = target; set.call(storage, recoveryKey, JSON.stringify(binding)); }
        state = bridge.compareQaState(state.token, target);
        binding = null; remove.call(storage, recoveryKey);
        window.ctqaPortableRecoveryCommitted = false;
        return true;
      };
      const change = (key, action, nextJournal) => {
        const relevant = keys.includes(key) || key === "qa-settings-preimage-v2";
        if (!relevant) return action();
        const before = values(), journal = get.call(storage, "qa-settings-preimage-v2");
        if (key === "qa-settings-preimage-v2" && nextJournal !== undefined) {
          if (journal !== null && journal !== nextJournal) throw new Error("QA_RECOVERY_JOURNAL_CHANGED");
          if (journal === null) {
            binding = { version: 1, token: { rootId: state.token.rootId, revision: state.token.revision, digest: state.token.digest }, pre: state.values, journal: nextJournal };
            set.call(storage, recoveryKey, JSON.stringify(binding));
          }
        }
        const result = action();
        if (get.call(storage, "qa-settings-preimage-v2") !== null) return result;
        try { flush(); return result; }
        catch (error) {
          for (const k of keys) write(k, before[k]);
          write("qa-settings-preimage-v2", journal);
          throw error;
        }
      };
      prototype.setItem = function (key, value) { return this === storage ? change(String(key), () => set.call(this, key, value), String(key) === "qa-settings-preimage-v2" ? String(value) : undefined) : set.call(this, key, value); };
      prototype.removeItem = function (key) { return this === storage ? change(String(key), () => remove.call(this, key)) : remove.call(this, key); };
      prototype.clear = function () { if (this === storage) throw new Error("QA_STATE_CLEAR_UNSUPPORTED"); return clear.call(this); };
      window.ctqaFlushPortableState = flush;
      window.ctqaLibraryId = state.token.rootId;
      window.ctqaPortableEnabled = true;
    } catch {
      window.ctqaPortableEnabled = false;
      throw new Error("QA_BOOTSTRAP_FAILED");
    }
  } });
}
