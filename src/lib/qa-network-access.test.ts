import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

function nativeAccess(status = "saved", user = "synthetic") {
  const main = readFileSync("electron/main.cjs", "utf8");
  const code = main.slice(
    main.indexOf("function folderFailure("),
    main.indexOf("async function bindingConfig("),
  );
  const netUse = vi.fn(async (): Promise<{ code: string; nativeCode?: number } | string> => ({
    code: "network-login-failed",
  }));
  const failed = new Map<string, string>();
  const open = new Function(
    "networkLogins",
    "netUse",
    "process",
    "failedNetworkAccounts",
    "networkAccountKey",
    code + ";return openSourceFolder;",
  )(
    () => ({
      connection: () => ({
        status,
        root: "synthetic-share",
        ...(status === "saved" ? { login: { user, password: "synthetic-only" } } : {}),
      }),
    }),
    netUse,
    { platform: "win32" },
    failed,
    () => "synthetic-account",
  );
  return {
    open,
    netUse,
    failed,
    source: { path: String.raw`\\synthetic\qa`, name: "Synthetic", kind: "network", user },
  };
}
it("does not repeat a rejected password or fall back to Windows access", async () => {
  const h = nativeAccess(),
    read = vi.fn();
  expect((await h.open(h.source, read)).ok).toBe(false);
  expect((await h.open(h.source, read)).ok).toBe(false);
  expect(h.netUse).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  h.failed.clear(); // A successful encrypted credential update releases this account.
  await h.open(h.source, read);
  expect(h.netUse).toHaveBeenCalledTimes(2);
});
it("refuses account conflict and missing explicit-account credentials", async () => {
  const h = nativeAccess(),
    read = vi.fn();
  h.netUse.mockResolvedValue({ code: "credential-conflict" });
  expect((await h.open(h.source, read)).diagnostic.code).toBe("credential-conflict");
  expect(read).not.toHaveBeenCalled();
  const missing = nativeAccess("none");
  expect((await missing.open(missing.source, read)).diagnostic.code).toBe("network-login-approval");
  expect(missing.netUse).not.toHaveBeenCalled();
});
it("allows existing Windows access with no explicit account and refuses disabled folders", async () => {
  const h = nativeAccess("none", ""),
    read = vi.fn(async () => ({}));
  h.netUse.mockResolvedValue("skipped");
  expect((await h.open(h.source, read)).ok).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
  expect((await h.open({ ...h.source, enabled: false }, read)).ok).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
});
it("does not latch transient offline failures but pauses unknown sign-in errors", async () => {
  const h = nativeAccess(),
    read = vi.fn(async () => ({}));
  h.netUse.mockResolvedValue({ code: "folder-unavailable" });
  expect((await h.open(h.source, read)).diagnostic.code).toBe("folder-unavailable");
  expect(h.failed.size).toBe(0);
  h.netUse.mockResolvedValue("ok");
  expect((await h.open(h.source, read)).ok).toBe(true);
  h.netUse.mockResolvedValue({ code: "network-login-unknown" });
  await h.open(h.source, read);
  await h.open(h.source, read);
  expect(h.netUse).toHaveBeenCalledTimes(3);
});
it("keeps a guest refusal visible without falling back or repeating the saved sign-in", async () => {
  const h = nativeAccess(),
    read = vi.fn();
  const issue = { code: "guest-blocked", nativeCode: 1272 };
  h.netUse.mockResolvedValue(issue);
  for (let i = 0; i < 2; i++) {
    const result = await h.open(h.source, read);
    expect(result.diagnostic).toEqual(issue);
    expect(result.error).toMatch(/guest access/);
  }
  expect(h.netUse).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});

it.each([86, 1326])(
  "rechecks a restored session after %i without resending the password",
  async (nativeCode) => {
    const h = nativeAccess();
    const read = vi.fn(async () => ({ total: 2 }));
    const issue = { code: "network-login-failed", nativeCode };
    h.netUse
      .mockResolvedValueOnce(issue)
      .mockResolvedValueOnce("skipped")
      .mockResolvedValueOnce("active")
      .mockResolvedValueOnce("skipped");
    const retry = () => h.open(h.source, read, undefined, true);
    expect((await retry()).diagnostic).toEqual(issue);
    expect((await retry()).diagnostic).toEqual(issue);
    expect(read).not.toHaveBeenCalled();
    expect(await retry()).toMatchObject({ ok: true, total: 2 });
    expect((await retry()).diagnostic).toEqual(issue);
    expect(read).toHaveBeenCalledOnce();
    for (const call of h.netUse.mock.calls.slice(1))
      expect(call).toEqual(["synthetic-share", { user: "synthetic" }, h.source.path, true]);
  },
);

it("does not treat session confirmation alone as readable folder access", async () => {
  const h = nativeAccess();
  const read = vi.fn(async () => {
    throw Object.assign(new Error(), { code: "EACCES" });
  });
  h.netUse
    .mockResolvedValueOnce({ code: "network-login-failed", nativeCode: 86 })
    .mockResolvedValueOnce("active");
  await h.open(h.source, read);
  expect((await h.open(h.source, read)).diagnostic.code).toBe("folder-access-denied");
});
