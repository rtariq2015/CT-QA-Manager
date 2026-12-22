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

// Build a separate offline updater. Only the launcher and app change between
// matching runtime builds. Pin every file in the helper, including reused DLLs.
const { execFileSync } = await import("node:child_process");
const { createHash } = await import("node:crypto");
const { copyFile, mkdir, readdir, writeFile } = await import("node:fs/promises");
const update = path.join(out, "CT QA Manager Update");
await mkdir(update);
const manifest = path.join(out, "update-manifest.txt");
const hashes = [];
for (const entry of await readdir(previousBuild, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  if (!entry.isFile()) throw new Error("Unexpected package entry");
  const source = path.join(entry.parentPath, entry.name);
  const name = path.relative(previousBuild, source);
  hashes.push(
    createHash("sha256")
      .update(await readFile(source))
      .digest("hex") +
      " " +
      name,
  );
  if (name === "CT QA Manager.exe" || name.startsWith("resources\\app\\")) {
    const dest = path.join(update, name === "CT QA Manager.exe" ? "launcher.bin" : name);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(source, dest);
  }
}
await writeFile(manifest, hashes.sort().join("\n"));
await copyFile(path.join(root, "scripts/Apply-Update.cmd"), path.join(update, "Apply-Update.cmd"));
execFileSync(
  path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
  [
    "/nologo",
    "/optimize+",
    "/r:System.Web.Extensions.dll",
    "/r:System.Windows.Forms.dll",
    "/resource:" + manifest + ",manifest",
    "/out:" + path.join(update, "Update-CT-QA-Manager.exe"),
    path.join(root, "scripts/Update.cs"),
  ],
  { stdio: "inherit" },
);
