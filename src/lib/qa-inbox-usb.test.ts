import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { nativeInboxHarness } from "@/test/native-inbox-harness";
const hash = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa-inbox-security-")); dirs.push(root);
  const native = nativeInboxHarness(root), bytes = Buffer.from("SYNTHETIC FAILED PDF"), entry = (await native.save("synthetic.pdf", "invalid-pdf", bytes))!;
  const target = path.join(root, "Review Inbox", ".recovery-acks", hash(JSON.stringify([entry.id, entry.inboxToken])) + ".json");
  return { root, native, bytes, entry, target };
}
it.each(["hardlink", "symlink"])("keeps capable-host %s acknowledgement defenses", async (kind) => {
  const f = await fixture(); await f.native.ack(f.entry.id, f.entry.inboxToken);
  const copy = path.join(f.root, "retained-synthetic-ack");
  if (kind === "hardlink") fs.linkSync(f.target, copy);
  else { fs.renameSync(f.target, copy); fs.symlinkSync(copy, f.target); }
  const before = fs.readFileSync(copy);
  expect((await nativeInboxHarness(f.root).list()).some((entry) => entry.id === f.entry.id)).toBe(true);
  await expect(f.native.ack(f.entry.id, f.entry.inboxToken)).rejects.toThrow();
  expect(fs.readFileSync(copy)).toEqual(before);
});
it("an unsafe pending marker cannot be bypassed by a complete v1 acknowledgement", async () => {
  const f = await fixture(); await f.native.ack(f.entry.id, f.entry.inboxToken);
  const outside = path.join(f.root, "synthetic-outside-marker"); fs.writeFileSync(outside, "SYNTHETIC DO NOT MODIFY");
  fs.symlinkSync(outside, f.target + ".pending");
  expect((await nativeInboxHarness(f.root).list()).some((entry) => entry.id === f.entry.id)).toBe(true);
  await expect(f.native.ack(f.entry.id, f.entry.inboxToken)).rejects.toThrow();
  expect(fs.readFileSync(outside, "utf8")).toBe("SYNTHETIC DO NOT MODIFY");
});
it("commit denied after complete candidate creation keeps original warning and candidate on helper recreation", async () => {
  const f = await fixture(), unlink = fs.unlinkSync;
  vi.spyOn(fs, "unlinkSync").mockImplementation((file) => { if (file === f.target + ".pending") throw Error("SYNTHETIC commit denied"); return unlink(file); });
  await expect(f.native.ack(f.entry.id, f.entry.inboxToken)).rejects.toThrow(); vi.restoreAllMocks();
  expect(JSON.parse(fs.readFileSync(f.target, "utf8"))).toMatchObject({ version: 1, acknowledged: true });
  const before = fs.readFileSync(f.target);
  expect((await nativeInboxHarness(f.root).list()).some((entry) => entry.id === f.entry.id)).toBe(true);
  await expect(f.native.ack(f.entry.id, f.entry.inboxToken)).rejects.toThrow(/failed; warning retained/);
  expect(fs.readFileSync(f.target)).toEqual(before);
});
