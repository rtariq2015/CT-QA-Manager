import { existsSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { createBuilder } from "vite";

if (process.platform !== "win32")
  throw new Error("Build on Windows to include and verify the required network login helper.");

const root = fileURLToPath(new URL("..", import.meta.url));
const out = path.join(root, "electron-release");
const { productName } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const previousBuild = path.join(out, `${productName}-win32-x64`);
if (
  ["QA Library", "QA State", "Settings.json"].some((name) =>
    existsSync(path.join(previousBuild, name)),
  )
) {
  throw new Error(
    `Preserve the QA Library, QA State and Settings.json in ${previousBuild} before rebuilding this package.`,
  );
}

process.env.VITE_DESKTOP = "1";
const builder = await createBuilder({ root });
await builder.buildApp();
await access(path.join(root, "dist", "client", "index.html"));

const appPaths = new Set(["", "/package.json", "/electron", "/dist", "/dist/client"]);
await packager({
  dir: root,
  platform: "win32",
  arch: "x64",
  out,
  download: { cacheRoot: path.join(out, ".cache") },
  overwrite: true,
  asar: false,
  prune: false,
  ignore: (file) =>
    !appPaths.has(file) && !file.startsWith("/electron/") && !file.startsWith("/dist/client/"),
});

// Build an isolated, noninteractive network helper beside the main process.
if (process.platform === "win32") {
  const { execFileSync } = await import("node:child_process");
  const compiler = path.join(
    process.env.SystemRoot,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "csc.exe",
  );
  const helper = path.join(previousBuild, "resources/app/electron/NetworkLogin.exe");
  execFileSync(compiler, [
    "/nologo",
    "/optimize+",
    "/out:" + helper,
    path.join(root, "scripts/NetworkLogin.cs"),
  ]);
  execFileSync(helper, [], {
    input:
      ["", "fixture", "synthetic"].map((x) => Buffer.from(x).toString("base64")).join("\n") + "\n",
    timeout: 8000,
  });
}
