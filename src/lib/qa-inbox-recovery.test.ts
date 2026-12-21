import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { nativeInboxHarness } from "@/test/native-inbox-harness";
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex"),
  dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function fixture(currentId = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa01b-inbox-"));
  dirs.push(root);
  const inbox = path.join(root, "Review Inbox");
  fs.mkdirSync(inbox);
  const bytes = Buffer.from("SYNTHETIC INVALID PDF ONLY"),
    id = currentId
      ? createHash("sha256")
          .update(JSON.stringify([null, null, null]))
          .update(bytes)
          .digest("hex")
      : hash(bytes),
    json = path.join(inbox, id + ".json"),
    pdf = path.join(inbox, id + ".pdf");
  const entry = {
    id,
    fileName: "synthetic.pdf",
    code: "invalid-pdf",
    at: "2026-12-15T10:00:00Z",
    archived: true,
  };
  fs.writeFileSync(json, JSON.stringify(entry));
  fs.writeFileSync(pdf, bytes);
  return { root, inbox, id, json, pdf, bytes, entry };
}
it.each([
  "malformed",
  "wrong-id",
  "invalid-code",
  "invalid-at",
  "reviewed-string",
  "missing-pdf",
  "zero-pdf",
  "directory-pdf",
  "symlink-pdf",
  "symlink-json",
  "orphan-pdf",
  "partial-temp",
])("retains visible recovery for %s across helper recreation", async (kind) => {
  const f = fixture();
  if (kind === "malformed") fs.writeFileSync(f.json, "{");
  if (kind === "wrong-id")
    fs.writeFileSync(f.json, JSON.stringify({ ...f.entry, id: "0".repeat(64), reviewed: true }));
  if (kind === "invalid-code")
    fs.writeFileSync(f.json, JSON.stringify({ ...f.entry, code: "invented", reviewed: true }));
  if (kind === "invalid-at")
    fs.writeFileSync(f.json, JSON.stringify({ ...f.entry, at: "not-a-date", reviewed: true }));
  if (kind === "reviewed-string")
    fs.writeFileSync(f.json, JSON.stringify({ ...f.entry, reviewed: "true" }));
  if (kind === "missing-pdf") fs.unlinkSync(f.pdf);
  if (kind === "zero-pdf") fs.writeFileSync(f.pdf, "");
  if (kind === "directory-pdf") {
    fs.unlinkSync(f.pdf);
    fs.mkdirSync(f.pdf);
  }
  if (kind === "symlink-pdf" || kind === "symlink-json") {
    const target = path.join(f.root, "outside-private");
    fs.writeFileSync(target, "SYNTHETIC PRIVATE TARGET");
    const file = kind === "symlink-pdf" ? f.pdf : f.json;
    fs.unlinkSync(file);
    fs.symlinkSync(target, file);
  }
  if (kind === "orphan-pdf") fs.unlinkSync(f.json);
  if (kind === "partial-temp") {
    fs.unlinkSync(f.json);
    fs.unlinkSync(f.pdf);
    fs.writeFileSync(path.join(f.inbox, "partial.tmp"), "PARTIAL SYNTHETIC");
  }
  const rawBefore =
    fs.existsSync(f.json) && fs.lstatSync(f.json).isFile() ? fs.readFileSync(f.json) : undefined;
  const first = await nativeInboxHarness(f.root).list();
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ code: "inbox-recovery", archived: false });
  expect(first[0]?.fileName).not.toContain("outside-private");
  const second = await nativeInboxHarness(f.root).list();
  expect(second).toEqual(first);
  if (kind === "missing-pdf" || kind === "orphan-pdf" || kind === "partial-temp")
    expect(first[0]?.recovery?.artifacts).toBe(1);
  if (rawBefore) expect(fs.readFileSync(f.json)).toEqual(rawBefore);
  if (kind.startsWith("symlink"))
    expect(fs.readFileSync(path.join(f.root, "outside-private")).toString()).toBe(
      "SYNTHETIC PRIVATE TARGET",
    );
});
it("keeps historically reviewed valid entries reviewed and old IDs intact", async () => {
  const f = fixture();
  fs.writeFileSync(f.json, JSON.stringify({ ...f.entry, reviewed: true }));
  const before = fs.readFileSync(f.json);
  expect(await nativeInboxHarness(f.root).list()).toEqual([]);
  expect(fs.readFileSync(f.json)).toEqual(before);
  expect(fs.readFileSync(f.pdf)).toEqual(f.bytes);
});
it("save encountering damaged existing metadata exposes recovery without overwrite", async () => {
  const f = fixture(true);
  fs.writeFileSync(f.json, "{");
  const native = nativeInboxHarness(f.root);
  const result = await native.save("same.pdf", "invalid-pdf", f.bytes);
  expect(result).toMatchObject({ id: f.id, code: "inbox-recovery", archived: false });
  expect(fs.readFileSync(f.json).toString()).toBe("{");
  expect(fs.readFileSync(f.pdf)).toEqual(f.bytes);
});
it("durably acknowledges exact recovery snapshots without rewriting damaged metadata and exposes later changes", async () => {
  const f = fixture();
  fs.writeFileSync(f.json, "{");
  const native = nativeInboxHarness(f.root),
    warning = (await native.list())[0]!;
  await native.ack(warning.id, warning.inboxToken);
  expect(await nativeInboxHarness(f.root).list()).toEqual([]);
  expect(fs.readFileSync(f.json).toString()).toBe("{");
  expect(fs.readFileSync(f.pdf)).toEqual(f.bytes);
  fs.writeFileSync(f.json, "{{");
  const changed = (await nativeInboxHarness(f.root).list())[0]!;
  expect(changed.id).toBe(warning.id);
  expect(changed.inboxToken).not.toBe(warning.inboxToken);
  await expect(native.ack(changed.id, warning.inboxToken)).rejects.toThrow(/changed/);
  expect((await native.list()).map((f) => f.id)).toContain(changed.id);
});
it("failed acknowledgement publication leaves the warning and raw artifacts intact", async () => {
  const f = fixture();
  fs.writeFileSync(f.pdf, "");
  const native = nativeInboxHarness(f.root),
    warning = (await native.list())[0]!,
    before = fs.readFileSync(f.json);
  const target = path.join(f.inbox, ".recovery-acks", hash(JSON.stringify([warning.id, warning.inboxToken])) + ".json"),
    open = fs.openSync;
  const spy = vi.spyOn(fs, "openSync").mockImplementation(((...args: Parameters<typeof fs.openSync>) => {
    if (args[0] === target) throw Error("SYNTHETIC exclusive acknowledgement publication denied");
    return open(...args);
  }) as typeof fs.openSync);
  await expect(native.ack(warning.id, warning.inboxToken)).rejects.toThrow();
  spy.mockRestore();
  expect((await nativeInboxHarness(f.root).list()).map((f) => f.id)).toContain(warning.id);
  expect(fs.readFileSync(f.json)).toEqual(before);
  expect(fs.readFileSync(f.pdf)).toEqual(Buffer.alloc(0));
});
it("healthy historical IDs can be acknowledged durably without rewriting original flags", async () => {
  const f = fixture(),
    native = nativeInboxHarness(f.root),
    before = fs.readFileSync(f.json),
    entry = (await native.list())[0]!;
  expect(entry.id).toBe(f.id);
  expect(Buffer.from(await native.open(f.id))).toEqual(f.bytes);
  await native.ack(entry.id, entry.inboxToken);
  expect(await nativeInboxHarness(f.root).list()).toEqual([]);
  expect(fs.readFileSync(f.json)).toEqual(before);
});
it("does not turn a committed acknowledgement into a reported failure on a later read", async () => {
  const f = fixture();
  fs.writeFileSync(f.json, "{");
  const native = nativeInboxHarness(f.root),
    warning = (await native.list())[0]!,
    target = path.join(
      f.inbox,
      ".recovery-acks",
      hash(JSON.stringify([warning.id, warning.inboxToken])) + ".json",
    ),
    open = fs.openSync, unlink = fs.unlinkSync;
  let committed = false;
  const commitSpy = vi.spyOn(fs, "unlinkSync").mockImplementation((file) => {
    const result = unlink(file);
    if (file === target + ".pending") committed = true;
    return result;
  });
  const spy = vi.spyOn(fs, "openSync").mockImplementation(((
    ...args: Parameters<typeof fs.openSync>
  ) => {
    if (args[0] === target && committed)
      throw Object.assign(Error("SYNTHETIC later read denied"), { code: "EACCES" });
    return open(...args);
  }) as typeof fs.openSync);
  await expect(native.ack(warning.id, warning.inboxToken)).resolves.toBeUndefined();
  expect(committed).toBe(true);
  spy.mockRestore();
  commitSpy.mockRestore();
  expect(await nativeInboxHarness(f.root).list()).toEqual([]);
  expect(fs.readFileSync(f.json).toString()).toBe("{");
  expect(fs.readFileSync(f.pdf)).toEqual(f.bytes);
});
it("retains the warning when acknowledgement staging cannot be committed", async () => {
  const f = fixture();
  fs.writeFileSync(f.json, "{");
  const native = nativeInboxHarness(f.root),
    warning = (await native.list())[0]!;
  const unlink = fs.unlinkSync;
  const spy = vi.spyOn(fs, "unlinkSync").mockImplementation((file) => {
    if (String(file).endsWith(".json.pending")) throw Error("SYNTHETIC acknowledgement commit denied");
    return unlink(file);
  });
  await expect(native.ack(warning.id, warning.inboxToken)).rejects.toThrow();
  spy.mockRestore();
  expect((await nativeInboxHarness(f.root).list()).map((entry) => entry.id)).toContain(f.id);
  expect(fs.readFileSync(f.json).toString()).toBe("{");
  expect(fs.readFileSync(f.pdf)).toEqual(f.bytes);
});
it("partial failed saves surface recovery on recreation and do not overwrite the partial artifact", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa01b-save-"));
  dirs.push(root);
  const native = nativeInboxHarness(root),
    bytes = Buffer.from("SYNTHETIC NEW INVALID PDF"),
    write = fs.writeFileSync;
  let calls = 0;
  const spy = vi.spyOn(fs, "writeFileSync").mockImplementation(((
    ...args: Parameters<typeof fs.writeFileSync>
  ) => {
    if (++calls === 2) throw Error("SYNTHETIC metadata write denied");
    return write(...args);
  }) as typeof fs.writeFileSync);
  await expect(native.save("new.pdf", "invalid-pdf", bytes)).rejects.toThrow();
  spy.mockRestore();
  const warning = (await nativeInboxHarness(root).list())[0]!;
  expect(warning.code).toBe("inbox-recovery");
  const result = await native.save("new.pdf", "invalid-pdf", bytes);
  expect(result?.id).toBe(warning.id);
  expect(result?.code).toBe("inbox-recovery");
});
it("an inaccessible Inbox is not silently reported as absent", async () => {
  const f = fixture(),
    exists = fs.existsSync,
    lstat = fs.lstatSync;
  vi.spyOn(fs, "existsSync").mockImplementation((file) =>
    file === f.inbox ? false : exists(file),
  );
  vi.spyOn(fs, "lstatSync").mockImplementation(((...args: Parameters<typeof fs.lstatSync>) => {
    if (args[0] === f.inbox)
      throw Object.assign(Error("SYNTHETIC private access"), { code: "EACCES" });
    return lstat(...args);
  }) as typeof fs.lstatSync);
  const entries = await nativeInboxHarness(f.root).list();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    code: "inbox-recovery",
    recovery: { reason: "root-unavailable", canAcknowledge: false },
  });
});
it("settles a stored PDF once the library holds a report read from the same bytes", async () => {
  const f = fixture(true),
    before = [fs.readFileSync(f.json), fs.readFileSync(f.pdf)],
    saved = new Set<string>(),
    native = nativeInboxHarness(f.root, (digest) => saved.has(digest));
  saved.add(hash("another PDF"));
  expect(await native.list()).toHaveLength(1);
  saved.add(hash(f.bytes));
  expect(await native.list()).toEqual([]);
  // Nothing is written, so the entry returns if the saved copy is lost.
  expect([fs.readFileSync(f.json), fs.readFileSync(f.pdf)]).toEqual(before);
  saved.clear();
  expect(await native.list()).toHaveLength(1);
});
it("confirms only stored PDFs it has checked, and none when the Inbox cannot be read", async () => {
  const f = fixture(true),
    saved = new Set<string>(),
    native = nativeInboxHarness(f.root, (digest) => saved.has(digest)),
    second = (await native.save("second.pdf", "invalid-pdf", Buffer.from("SYNTHETIC SECOND")))!;
  expect(await native.settled([f.id, second.id])).toEqual([]);
  saved.add(hash(f.bytes));
  expect(await native.settled([f.id, second.id, "0".repeat(64)])).toEqual([f.id]);
  await expect(native.settled(["../outside"])).rejects.toThrow();
  const lstat = fs.lstatSync,
    spy = vi.spyOn(fs, "lstatSync").mockImplementation(((
      ...args: Parameters<typeof fs.lstatSync>
    ) => {
      if (args[0] === f.inbox) throw Object.assign(Error("SYNTHETIC offline"), { code: "EACCES" });
      return lstat(...args);
    }) as typeof fs.lstatSync);
  expect(await native.settled([f.id])).toEqual([]);
  spy.mockRestore();
  fs.writeFileSync(f.pdf, "SYNTHETIC replaced bytes");
  saved.add(hash("SYNTHETIC replaced bytes"));
  expect(await native.settled([f.id])).toEqual([]);
  fs.rmSync(f.inbox, { recursive: true });
  expect(await native.settled([f.id])).toEqual([]);
});
it("every action the window can ask for has a handler in the program", () => {
  const read = (file: string) => fs.readFileSync(file, "utf8"),
    main = read("electron/main.cjs"),
    asked = [...read("electron/preload.cjs").matchAll(/invoke\("(ctqa:\w+)"/g)].map((m) => m[1]!);
  expect(asked).toContain("ctqa:settledFailedImports");
  expect(asked.filter((name) => !main.includes(`handleAppMessage("${name}"`))).toEqual([]);
  expect(read("electron/preload.cjs")).toMatch(/\bsettledFailedImports: \(ids\) =>/);
});
it("never settles a damaged stored PDF", async () => {
  const f = fixture();
  fs.writeFileSync(f.pdf, "SYNTHETIC replaced bytes");
  expect(await nativeInboxHarness(f.root, () => true).list()).toMatchObject([
    { code: "inbox-recovery", recovery: { reason: "pdf-inconsistent" } },
  ]);
});
it("stores another unreadable PDF without reading the ones already stored", async () => {
  const f = fixture(),
    native = nativeInboxHarness(f.root),
    open = vi.spyOn(fs, "openSync"),
    bytes = Buffer.from("SYNTHETIC SECOND INVALID PDF");
  const entry = await native.save("second.pdf", "invalid-pdf", bytes);
  expect(entry).toMatchObject({ fileName: "second.pdf", archived: true });
  expect(open.mock.calls.filter(([file]) => file === f.pdf || file === f.json)).toEqual([]);
  open.mockRestore();
  expect(await native.list()).toHaveLength(2);
  expect(await native.save("again.pdf", "invalid-pdf", bytes)).toMatchObject({ id: entry!.id });
  expect(await native.list()).toHaveLength(2);
});
