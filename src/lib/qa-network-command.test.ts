import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
const { createNetUse, networkAccountKey } = createRequire(import.meta.url)(
  "../../electron/network-access.cjs",
);
it.each([
  [53, "folder-unavailable"],
  [67, "folder-unavailable"],
  [1326, "network-login-failed"],
  [86, "network-login-failed"],
  [1219, "credential-conflict"],
  [5, "network-login-unknown"],
])("classifies Windows error %s without exposing output", async (code, expected) => {
  const exec = vi.fn((_cmd, _args, options, done) => {
    expect(options.timeout).toBe(8000);
    done({}, "", `System error ${code} has occurred. synthetic-only`);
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
