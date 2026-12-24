"use strict";
const { shareRoot } = require("./network-logins.cjs");
const networkAccountKey = (source) =>
  JSON.stringify([
    (shareRoot(source.path) ?? source.path.trim().replace(/\//g, "\\")).toLowerCase(),
    (source.user ?? "").trim().toLowerCase(),
  ]);
function createNetUse(execFile, platform = process.platform) {
  return (root, login, restoreFolder, activeOnly = false) =>
    new Promise((resolve) => {
      if (platform !== "win32") return resolve("skipped");
      const target = restoreFolder?.trim().replace(/\//g, "\\").replace(/\\+$/, "");
      const mapped = target && /^[a-z]:($|\\)/i.test(target);
      const restore = target && (mapped ? !login : shareRoot(target) && shareRoot(target) === root);
      if (activeOnly && (!restore || mapped || !login?.user || login.password)) return resolve("skipped");
      if (!restore && (!root || !login)) return resolve("skipped");
      const child = execFile(
        require("node:path").join(__dirname, "NetworkLogin.exe"),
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
          [root ?? "", login?.user ?? "", login?.password ?? "", ...(restore ? [mapped && target.length === 2 ? target + "\\" : target] : [])]
            .map((value) => Buffer.from(value, "utf8").toString("base64"))
            .join("\n") + "\n",
        );
      }
    });
}
module.exports = { createNetUse, networkAccountKey };
