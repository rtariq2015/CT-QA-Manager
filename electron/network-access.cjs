"use strict";
const { shareRoot } = require("./network-logins.cjs");
const helper = require("node:path").join(__dirname, "NetworkLogin.exe");

function scanNetworkSource(config, binding, requested, portable) {
  const saved = config.sources.find((s) => s.id === binding.sourceId);
  if (saved?.kind !== "network") throw new Error("Network folder settings changed");
  // Portable Settings.json deliberately omits machine accounts. The window
  // restores that one field from this installation's cache. Accept only a
  // selector for the exact committed folder, never a supplied path/password.
  // openSourceFolder still requires an approved login for that share AND user.
  const account = requested.user?.trim();
  if (!account || saved.user?.trim()) return saved;
  if (!portable || saved.path !== requested.path ||
      saved.name !== requested.name || !shareRoot(saved.path))
    throw new Error("Network folder settings changed");
  return { ...saved, user: account };
}

// Ask the Windows network provider for a drive's target, even if Windows
// has not reconnected it yet. The proposal is never applied automatically.
async function mappedSharePath(execFile, source, platform = process.platform) {
  if (platform !== "win32" || source?.kind !== "network" || source.enabled === false ||
      source.user?.trim() || source.portableFolderId) return null;
  const path = source.path.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  if (!/^[a-z]:\\/i.test(source.path.trim().replace(/\//g, "\\"))) return null;
  const parts = path.split("\\").slice(1);
  const unsafe = (part) => !part || part.trim() !== part || part.endsWith(".") ||
    /[<>:"|?*\x00-\x1f/]/.test(part);
  if (parts.some(unsafe)) return null;
  return new Promise((resolve) => {
    const child = execFile(helper, ["--lookup"], {
      windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024,
    }, (error, stdout) => {
      if (error || !stdout) return resolve(null);
      const remote = Buffer.from(stdout.trim(), "base64").toString("utf8");
      if (!shareRoot(remote) || !remote.startsWith("\\\\") ||
          remote.slice(2).split("\\").some(unsafe)) return resolve(null);
      resolve([remote, ...parts].join("\\"));
    });
    child?.stdin?.on("error", () => resolve(null));
    child?.stdin?.end(Buffer.from(path.slice(0, 2)).toString("base64") + "\n");
  });
}
const networkAccountKey = (source) =>
  JSON.stringify([
    (shareRoot(source.path) ?? source.path.trim().replace(/\//g, "\\")).toLowerCase(),
    (source.user ?? "").trim().toLowerCase(),
  ]);
function createNetUse(execFile, platform = process.platform) {
  const invoke = (root, login, restoreFolder, activeOnly = false) =>
    new Promise((resolve) => {
      if (platform !== "win32") return resolve("skipped");
      const target = restoreFolder?.trim().replace(/\//g, "\\").replace(/\\+$/, "");
      const mapped = target && /^[a-z]:($|\\)/i.test(target);
      const restore = mapped && !login && !root;
      if (activeOnly && (!root || shareRoot(target) !== root || !login?.user || login.password))
        return resolve("skipped");
      if (!restore && (!root || !login || (target && shareRoot(target) !== root))) return resolve("skipped");
      const child = execFile(
        helper,
        activeOnly ? ["--active"] : restore ? ["--restore"] : [],
        { windowsHide: true, timeout: restore ? 20_000 : 8_000, killSignal: "SIGTERM", maxBuffer: 64 * 1024 },
        (err, stdout) => {
          if (activeOnly) return resolve(!err && stdout?.trim() === "active" ? "active" : "skipped");
          if (!err) return resolve(restore && stdout?.trim() === "restored" ? "restored" : "ok");
          const nativeCode = Number.isInteger(err.code) ? err.code : undefined;
          if (nativeCode === 1272) return resolve({ code: "guest-blocked", nativeCode });
          const code =
            nativeCode === 5
              ? "folder-access-denied"
              : [85, 1202, 1219, 170, 2401, 2402, 2404].includes(nativeCode)
                ? "credential-conflict"
                : [86, 1326, 1330, 1331, 1909].includes(nativeCode)
                  ? "network-login-failed"
                  : err.killed || [53, 64, 67, 121, 1201, 1222, 1231, 1232, 1236].includes(nativeCode)
                    ? "folder-unavailable"
                    : "network-login-unknown";
          resolve({ code, nativeCode });
        },
      );
      if (child?.stdin) {
        child.stdin.on("error", () => resolve({ code: "network-login-unknown" }));
        child.stdin.end(
          [root ?? "", login?.user ?? "", login?.password ?? "", ...(restore || activeOnly ? [mapped && target.length === 2 ? target + "\\" : target] : [])]
            .map((value) => Buffer.from(value, "utf8").toString("base64"))
            .join("\n") + "\n",
        );
      }
    });
  return async (root, login, folder, activeOnly = false) => {
    // A direct UNC connection must never depend on an Explorer drive letter.
    // Reuse only a verified matching Windows session. Never fall back to a
    // different account or pass the password to the read-only probe.
    if (!activeOnly && root && login?.user && folder) {
      const session = await invoke(root, { user: login.user }, folder, true);
      if (session === "active") return session;
    }
    return invoke(root, login, folder, activeOnly);
  };
}
module.exports = { createNetUse, networkAccountKey, mappedSharePath, scanNetworkSource };
