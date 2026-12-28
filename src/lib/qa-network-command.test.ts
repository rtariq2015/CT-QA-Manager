import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
const { createNetUse, networkAccountKey, mappedSharePath, scanNetworkSource } = createRequire(
  import.meta.url,
)("../../electron/network-access.cjs");
it.each([
  [1201, "folder-unavailable"],
  [1222, "folder-unavailable"],
  [1272, "guest-blocked"],
  [53, "folder-unavailable"],
  [67, "folder-unavailable"],
  [1326, "network-login-failed"],
  [86, "network-login-failed"],
  [1219, "credential-conflict"],
  [5, "folder-access-denied"],
])("classifies Windows error %s without exposing output", async (code, expected) => {
  const exec = vi.fn((_cmd, _args, options, done) => {
    expect(options.timeout).toBe(8000);
    done({ code }, "", `System error ${code} has occurred. synthetic-only`);
  });
  expect(
    await createNetUse(exec, "win32")("synthetic", { user: "synthetic", password: "synthetic" }),
  ).toEqual({ code: expected, nativeCode: code });
});
it("classifies a killed command as transient and canonicalizes share/account aliases", async () => {
  const exec = vi.fn((_cmd, _args, _options, done) => done({ killed: true }, "", ""));
  expect((await createNetUse(exec, "win32")("synthetic", {})).code).toBe("folder-unavailable");
  expect(networkAccountKey({ path: " //SERVER/Share/one ", user: " USER " })).toBe(
    networkAccountKey({ path: String.raw`\\server\share\two`, user: "user" }),
  );
});

it("native login storage rejects drive-letter credentials before encryption or persistence", () => {
  const { createNetworkLogins } = createRequire(import.meta.url)(
    "../../electron/network-logins.cjs",
  );
  const encryptString = vi.fn();
  const logins = createNetworkLogins("/synthetic-unused-logins", "/synthetic-unused-legacy", {
    isEncryptionAvailable: () => true,
    encryptString,
  });
  expect(() =>
    logins.save(
      { kind: "network", path: String.raw`C:\Users\Synthetic\Temp\qa`, user: "synthetic" },
      "synthetic-only",
    ),
  ).toThrow(/network path with a server and share/);
  expect(encryptString).not.toHaveBeenCalled();
});

it("passes credentials over stdin only and accepts Unicode without shell parsing", async () => {
  const root = String.raw`\\192.0.2.10\QA`;
  const user = String.raw`TEST\example`,
    password = "synthetic & é\n'";
  const end = vi.fn();
  const exec = vi.fn((cmd, args, _opts, done) => {
    expect(cmd).toMatch(/NetworkLogin\.exe$/);
    expect(args).toEqual([]);
    done(null);
    return { stdin: { on: vi.fn(), end } };
  });
  expect(await createNetUse(exec, "win32")(root, { user, password })).toBe("ok");
  expect(
    end.mock.calls[0]![0].trim()
      .split("\n")
      .map((x: string) => Buffer.from(x, "base64").toString()),
  ).toEqual([root, user, password]);
});

it("only uses the restore helper for eligible scans and keeps the path and login off argv", async () => {
  const end = vi.fn();
  const exec = vi.fn((_cmd, args, _opts, done) => {
    expect(args).toEqual(["--restore"]);
    done(null, "restored\r\n");
    return { stdin: { on: vi.fn(), end } };
  });
  const run = createNetUse(exec, "win32");
  expect(await run(undefined, undefined)).toBe("skipped");
  expect(await run(undefined, undefined, "/tmp/fixture")).toBe("skipped");
  expect(exec).not.toHaveBeenCalled();
  expect(await run(undefined, undefined, "J:\\")).toBe("restored");
  const root = String.raw`\\synthetic\qa`;
  expect(await run(root, undefined, root + "\\reports")).toBe("skipped");
  expect(exec).toHaveBeenCalledOnce();
  const fields = (n: number) =>
    end.mock.calls[n]![0].split("\n")
      .slice(0, 4)
      .map((v: string) => Buffer.from(v, "base64").toString());
  expect(fields(0)).toEqual(["", "", "", "J:\\"]);
});

it.each([true, false])(
  "connects directly without drive restoration (active=%s)",
  async (active) => {
    const calls: string[][] = [];
    const exec = vi.fn((_cmd, args, _options, done) => {
      done(null, active ? "active" : "");
      return {
        stdin: {
          on: vi.fn(),
          end: (value: string) =>
            calls.push(
              value
                .trim()
                .split("\n")
                .map((s) => Buffer.from(s, "base64").toString()),
            ),
        },
      };
    });
    const root = "\\\\synthetic\\QA";
    const result = await createNetUse(exec, "win32")(
      root,
      { user: "fixture", password: "synthetic" },
      root + "\\reports",
    );
    expect(result).toBe(active ? "active" : "ok");
    expect(exec.mock.calls.map((call) => call[1])).toEqual(
      active ? [["--active"]] : [["--active"], []],
    );
    expect(calls[0]).toEqual([root, "fixture", "", root + "\\reports"]);
    if (!active) expect(calls[1]).toEqual([root, "fixture", "synthetic"]);
  },
);

it("looks up just the drive letter and preserves the exact scanner subfolder", async () => {
  const end = vi.fn();
  const exec = vi.fn((_cmd, args, _options, done) => {
    expect(args).toEqual(["--lookup"]);
    done(null, Buffer.from("\\\\synthetic\\QA\\Étage 2").toString("base64"));
    return { stdin: { on: vi.fn(), end } };
  });
  const source = { path: "J:\\Archive\\Reports", kind: "network" };
  expect(await mappedSharePath(exec, source, "win32")).toBe(
    "\\\\synthetic\\QA\\Étage 2\\Archive\\Reports",
  );
  expect(Buffer.from(end.mock.calls[0]![0], "base64").toString()).toBe("J:");
  for (const update of [
    { kind: "local" },
    { enabled: false },
    { user: "fixture" },
    { path: "J:\\..\\Other" },
    { path: "J:" },
    { path: "\\\\synthetic\\QA" },
  ])
    expect(await mappedSharePath(exec, { ...source, ...update }, "win32")).toBeNull();
  expect(await mappedSharePath(exec, source, "linux")).toBeNull();
  expect(exec).toHaveBeenCalledOnce();
});

it.each(["C:\\QA", "\\\\?\\C:\\other", "\\\\synthetic\\QA\\..\\other", "\\\\synthetic\\QA\n"])(
  "refuses an invalid Windows mapping response %s",
  async (path) => {
    const exec = vi.fn((_cmd, _args, _opts, done) =>
      done(null, Buffer.from(path).toString("base64")),
    );
    expect(await mappedSharePath(exec, { kind: "network", path: "J:\\" }, "win32")).toBeNull();
  },
);

it("uses a password-free, read-only probe limited to the exact share", async () => {
  const end = vi.fn();
  const exec = vi.fn((_cmd, args, _options, done) => {
    expect(args).toEqual(["--active"]);
    done(null, "active\r\n");
    return { stdin: { on: vi.fn(), end } };
  });
  const run = createNetUse(exec, "win32");
  const root = String.raw`\\synthetic\QA`;
  const login = { user: "fixture" };
  expect(await run(root, login, root + "\\reports", true)).toBe("active");
  expect(
    end.mock.calls[0]![0].split("\n").map((s: string) => Buffer.from(s, "base64").toString()),
  ).toEqual([root, "fixture", "", root + "\\reports", ""]);
  expect(await run(root, login, root + "2", true)).toBe("skipped");
  expect(await run(root, { ...login, password: "fixture" }, root, true)).toBe("skipped");
  expect(exec).toHaveBeenCalledOnce();
});

it("restores only the machine account selector for an already-bound portable share", () => {
  const { createNetworkLogins } = createRequire(import.meta.url)(
    "../../electron/network-logins.cjs",
  );
  const source = {
    id: "s1",
    name: "test",
    kind: "network",
    path: String.raw`\\server\test\QA`,
    user: "",
  };
  const config = { sources: [source] };
  const binding = { sourceId: source.id };
  const request = { ...source, user: "  synthetic ", password: "ignored" };
  const logins = createNetworkLogins("/synthetic-unused-logins", "/synthetic-unused-legacy", {});
  logins.save(request, "fixture-only", false);
  expect(logins.connection(source).login).toBeUndefined();
  const selected = scanNetworkSource(config, binding, request, true);
  expect(selected).toEqual({ ...source, user: "synthetic" });
  expect(source.user).toBe("");
  expect(logins.connection(selected).login).toEqual({
    user: "synthetic",
    password: "fixture-only",
  });
  expect(
    logins.connection(scanNetworkSource(config, binding, { ...request, user: "alternate" }, true))
      .login,
  ).toBeUndefined();
  expect(() => scanNetworkSource(config, binding, request, false)).toThrow("settings changed");
  for (const change of [{ path: String.raw`\\other\test\QA` }, { name: "other" }]) {
    expect(() => scanNetworkSource(config, binding, { ...request, ...change }, true)).toThrow(
      "settings changed",
    );
  }
  for (const change of [
    { path: "Q:\\Reports" },
    { kind: "local" },
    { path: String.raw`\\server` },
  ]) {
    expect(() =>
      scanNetworkSource(
        { sources: [{ ...source, ...change }] },
        binding,
        { ...request, ...change },
        true,
      ),
    ).toThrow("settings changed");
  }
});
