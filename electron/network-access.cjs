"use strict";
const { shareRoot } = require("./network-logins.cjs");
const networkAccountKey = (source) =>
  JSON.stringify([
    (shareRoot(source.path) ?? source.path.trim().replace(/\//g, "\\")).toLowerCase(),
    (source.user ?? "").trim().toLowerCase(),
  ]);
function createNetUse(execFile, platform = process.platform) {
  return (root, login) =>
    new Promise((resolve) => {
      if (platform !== "win32" || !root || !login) return resolve("skipped");
      execFile(
        "net",
        [
          "use",
          root,
          login.password,
          ...(login.user ? [`/user:${login.user}`] : []),
          "/persistent:no",
        ],
        { windowsHide: true, timeout: 8_000, killSignal: "SIGTERM", maxBuffer: 64 * 1024 },
        (err, _out, stderr) => {
          if (!err) return resolve("ok");
          const match = /\b(?:System error|error)\s+(\d+)\b/i.exec(String(stderr));
          const nativeCode = match ? Number(match[1]) : undefined;
          const code =
            nativeCode === 1219
              ? "credential-conflict"
              : [86, 1326, 1330, 1331, 1909].includes(nativeCode)
                ? "network-login-failed"
                : err.killed || [53, 64, 67, 121, 1231, 1232, 1236].includes(nativeCode)
                  ? "folder-unavailable"
                  : "network-login-unknown";
          resolve({ code, nativeCode });
        },
      );
    });
}
module.exports = { createNetUse, networkAccountKey };
