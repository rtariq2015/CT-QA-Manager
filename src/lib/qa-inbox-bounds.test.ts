import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { nativeInboxHarness } from "@/test/native-inbox-harness";
const dirs: string[] = [],
  limits = { metadata: 64 * 1024, ack: 1024 };
const hash = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of dirs.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
async function fixture(kind: "metadata" | "ack") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctqa01b-bounds-"));
  dirs.push(root);
  const inbox = path.join(root, "Review Inbox");
  fs.mkdirSync(inbox);
  const bytes = Buffer.from("SYNTHETIC INVALID PDF"),
    id = hash(bytes);
  const metadata = path.join(inbox, id + ".json"),
    pdf = path.join(inbox, id + ".pdf");
  fs.writeFileSync(pdf, bytes);
  fs.writeFileSync(
    metadata,
    JSON.stringify({
      id,
      fileName: "synthetic.pdf",
      code: "invalid-pdf",
      at: "2026-12-15T10:00:00Z",
      archived: true,
    }),
  );
  if (kind === "metadata") return { root, inbox, target: metadata, id, pdf, bytes };
  const native = nativeInboxHarness(root),
    entry = (await native.list())[0]!;
  await native.ack(entry.id, entry.inboxToken);
  const target = path.join(
    inbox,
    ".recovery-acks",
    hash(JSON.stringify([id, entry.inboxToken])) + ".json",
  );
  return { root, inbox, target, id, pdf, bytes };
}
function traceReads(target: string, grow = false) {
  const open = fs.openSync,
    fstat = fs.fstatSync,
    read = fs.readFileSync;
  const descriptors = new Set<number>();
  let grown = false;
  vi.spyOn(fs, "openSync").mockImplementation(((...args: Parameters<typeof fs.openSync>) => {
    const fd = open(...args);
    if (args[0] === target) descriptors.add(fd);
    else descriptors.delete(fd);
    return fd;
  }) as typeof fs.openSync);
  vi.spyOn(fs, "fstatSync").mockImplementation(((...args: Parameters<typeof fs.fstatSync>) => {
    const stat = fstat(...args);
    if (grow && !grown && descriptors.has(args[0])) {
      grown = true;
      fs.appendFileSync(target, " ".repeat(20));
    }
    return stat;
  }) as typeof fs.fstatSync);
  const full: number[] = [];
  vi.spyOn(fs, "readFileSync").mockImplementation(((
    ...args: Parameters<typeof fs.readFileSync>
  ) => {
    if (typeof args[0] === "number" && descriptors.has(args[0])) full.push(args[0]);
    return read(...args);
  }) as typeof fs.readFileSync);
  const chunk = fs.readSync,
    bounded: number[] = [];
  vi.spyOn(fs, "readSync").mockImplementation(((
    fd: number,
    buffer: NodeJS.ArrayBufferView,
    offset: number,
    length: number,
    position: number | null,
  ) => {
    if (descriptors.has(fd)) bounded.push(length);
    return chunk(fd, buffer, offset, length, position);
  }) as typeof fs.readSync);
  return { full, bounded };
}
it.each(["metadata", "ack"] as const)(
  "bounds %s at zero, limit and limit+1 without whole-file JSON reads",
  async (kind) => {
    const f = await fixture(kind),
      original = fs.readFileSync(f.target),
      limit = limits[kind];
    for (const size of [0, limit, limit + 1]) {
      const contents =
        size === 0
          ? Buffer.alloc(0)
          : Buffer.concat([original, Buffer.alloc(size - original.length, 32)]);
      fs.writeFileSync(f.target, contents);
      const trace = traceReads(f.target);
      const entries = await nativeInboxHarness(f.root).list();
      expect(trace.full).toEqual([]);
      if (size === limit) {
        if (kind === "metadata") expect(entries).toHaveLength(1);
        else expect(entries).toEqual([]);
        expect(entries.some((e) => e.recovery)).toBe(false);
      } else {
        expect(entries.some((e) => e.recovery)).toBe(true);
        if (size > limit) {
          expect(entries.find((e) => e.recovery)).toMatchObject({
            fileName: "Inbox recovery required",
            at: "",
            recovery: { canAcknowledge: false },
          });
          expect(trace.bounded).toEqual([]);
        }
      }
      expect(fs.readFileSync(f.target)).toEqual(contents);
      expect(fs.readFileSync(f.pdf)).toEqual(f.bytes);
      vi.restoreAllMocks();
    }
  },
);
it.each(["metadata", "ack"] as const)(
  "caps growing %s reads and refuses an unread exact snapshot",
  async (kind) => {
    const f = await fixture(kind),
      limit = limits[kind],
      original = fs.readFileSync(f.target);
    fs.writeFileSync(
      f.target,
      Buffer.concat([original, Buffer.alloc(limit - original.length, 32)]),
    );
    const trace = traceReads(f.target, true),
      entries = await nativeInboxHarness(f.root).list();
    expect(trace.full).toEqual([]);
    const warning = entries.find((e) => e.recovery)!;
    expect(warning).toBeDefined();
    expect(warning.recovery?.canAcknowledge).toBe(false);
    expect(trace.bounded.every((length) => length <= limit + 1)).toBe(true);
    const before = fs.readFileSync(f.target);
    await expect(nativeInboxHarness(f.root).ack(warning.id, warning.inboxToken)).rejects.toThrow();
    expect(fs.readFileSync(f.target)).toEqual(before);
  },
);
it.each(["metadata", "ack"] as const)(
  "preserves malformed within-bound %s as an exact recovery snapshot",
  async (kind) => {
    const f = await fixture(kind);
    fs.writeFileSync(f.target, "{");
    const native = nativeInboxHarness(f.root),
      warnings = await native.list();
    const warning = warnings.find((entry) => entry.recovery)!;
    expect(warning).toMatchObject({
      fileName: "Inbox recovery required",
      at: "",
      recovery: { canAcknowledge: true },
    });
    await native.ack(warning.id, warning.inboxToken);
    expect((await nativeInboxHarness(f.root).list()).some((entry) => entry.id === warning.id)).toBe(
      false,
    );
    expect(fs.readFileSync(f.target).toString()).toBe("{");
    expect(fs.readFileSync(f.pdf)).toEqual(f.bytes);
  },
);
it.each(["sidecar", "root"])(
  "does not read unknown %s temp content and keeps generated records compatible",
  async (kind) => {
    const f = await fixture("ack"),
      target = path.join(
        f.inbox,
        ...(kind === "sidecar" ? [".recovery-acks", "unknown.tmp"] : ["unknown.tmp"]),
      );
    fs.writeFileSync(target, "SYNTHETIC PRIVATE UNTRUSTED CONTENT");
    const trace = traceReads(target);
    const warnings = await nativeInboxHarness(f.root).list();
    expect(trace.full).toEqual([]);
    expect(trace.bounded).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.recovery?.canAcknowledge).toBe(false);
    expect(warnings[0]?.fileName).not.toContain("PRIVATE");
    expect(fs.readFileSync(target).toString()).toBe("SYNTHETIC PRIVATE UNTRUSTED CONTENT");
    const generated = await nativeInboxHarness(f.root).save(
      "\u0800".repeat(512),
      "invalid-pdf",
      Buffer.from("SYNTHETIC NEW"),
    );
    expect(generated?.archived).toBe(true);
    expect(fs.statSync(path.join(f.inbox, generated!.id + ".json")).size).toBeLessThan(
      limits.metadata,
    );
  },
);
