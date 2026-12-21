import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { nativeCaptureHarness } from "@/test/native-capture-harness";
import { DEFAULT, buildSettingsJson, normalizeConfig } from "./qa-settings";
import { newSource, newUnit } from "./qa-identity";
import { parseSiemensPages } from "./qa-parser";
const require = createRequire(import.meta.url);
const fsp: typeof import("node:fs/promises") = require("node:fs/promises");
const { createPortableCapture, LIMITS } = require("../../electron/portable-snapshot.cjs");
const { createBoundedFileContext, readBoundedFile } = require("../../electron/folder-scan.cjs");
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
interface Member {
  id: string;
  name: string;
  kind: string;
  byteLength: number;
  sha256: string;
}
interface Begin {
  token: string;
  epoch: number;
  inventoryDigest: string;
  members: Member[];
  catalog: { key: string; record: { path: string; report: unknown } }[];
  inbox: { entry: { id: string; reviewed?: boolean } }[];
  acknowledgements: unknown[];
  backupComplete: false;
}
interface Engine {
  beginCapture(owner: object): Promise<Begin>;
  readCaptureMember(
    owner: object,
    token: string,
    epoch: number,
    id: string,
  ): Promise<{ bytes: Uint8Array }>;
  finishCapture(owner: object, token: string, epoch: number, digest: string): Promise<unknown>;
  cancelCapture(owner: object, token: string, epoch: number): Promise<unknown>;
  revokeRequester(owner: object): Promise<void>;
  shutdown(): Promise<void>;
}
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
}
afterEach(() => vi.restoreAllMocks());
/** Forward actual helper/Node operations; retain only fixed guard-read labels. */
function observeIdentityConditions() {
  const nativeFs: object = require("node:fs"),
    helper: object = require("../../electron/fs-identity.cjs");
  const fields = new Set([
    "dev",
    "ino",
    "mode",
    "size",
    "nlink",
    "mtimeNs",
    "ctimeNs",
    "mtimeMs",
    "ctimeMs",
  ]);
  const labels: string[] = [],
    restore: (() => void)[] = [];
  type Callable = (...args: unknown[]) => unknown;
  const proxy = (value: unknown, label: string) =>
    !value || typeof value !== "object"
      ? value
      : new Proxy(value, {
          get(target, key, receiver) {
            if (typeof key === "string" && fields.has(key)) {
              labels.push(label + ":" + key);
              if (labels.length > 12) labels.shift();
            }
            return Reflect.get(target, key, receiver);
          },
        });
  const read = (target: object, key: string, async: boolean, label: string) => {
    const original: unknown = Reflect.get(target, key);
    if (typeof original !== "function") throw Error("DIAGNOSTIC_METHOD_MISSING");
    const invoke = (args: unknown[]) => {
      const options = args.at(-1);
      const exact =
        options && typeof options === "object" && Reflect.get(options, "bigint") === true;
      const result: unknown = Reflect.apply(original, target, args);
      return async
        ? Promise.resolve(result).then((v) => proxy(v, label + (exact ? ":exact" : ":ordinary")))
        : proxy(result, label + (exact ? ":exact" : ":ordinary"));
    };
    const spy = vi
      .spyOn(target as Record<string, Callable>, key)
      .mockImplementation((...args) => invoke(args));
    return () => spy.mockRestore();
  };
  for (const method of ["statSync", "lstatSync", "fstatSync"])
    restore.push(read(nativeFs, method, false, method));
  for (const method of ["stat", "lstat"]) restore.push(read(fsp, method, true, method));
  for (const method of [
    "statSync",
    "lstatSync",
    "fstatSync",
    "stat",
    "lstat",
    "handleStat",
    "identity",
  ]) {
    const original: unknown = Reflect.get(helper, method);
    if (typeof original !== "function") throw Error("DIAGNOSTIC_METHOD_MISSING");
    const failed = () => console.info("FS_IDENTITY_CONDITION", method, labels.join("|"));
    const spy = vi
      .spyOn(helper as Record<string, Callable>, method)
      .mockImplementation((...args) => {
        labels.length = 0;
        const undo =
          method === "handleStat" ? read(args[0] as object, "stat", true, "handle-stat") : () => {};
        try {
          const result: unknown = Reflect.apply(original, helper, args);
          if (["stat", "lstat", "handleStat"].includes(method))
            return Promise.resolve(result)
              .catch((error: unknown) => {
                failed();
                throw error;
              })
              .finally(undo);
          undo();
          return result;
        } catch (error) {
          failed();
          undo();
          throw error;
        }
      });
    restore.push(() => spy.mockRestore());
  }
  return () => {
    for (const undo of restore.reverse()) undo();
    labels.length = 0;
  };
}
async function fixture(options: { empty?: boolean; coldCatalog?: boolean } = {}) {
  const h = nativeCaptureHarness(),
    unit = newUnit("Synthetic Drive", "drive"),
    source = newSource(unit, path.join(h.root, "intake"));
  fs.mkdirSync(source.path);
  fs.writeFileSync(path.join(source.path, "sentinel.txt"), "untouched source");
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [source],
    assignments: {},
  });
  await h.call("ctqa:compareSettings", null, buildSettingsJson(config));
  const library = h.native.libraryRoot();
  const bytes = Buffer.from("%PDF-1.4\nsynthetic native byte fixture only\n%%EOF\n");
  const report = {
    ...parseSiemensPages(
      [
        {
          page: 1,
          lines: [
            "Product Name SOMATOM Drive",
            "Software Version syngo CT VB30A",
            "2026-12-15 07:05:14",
          ],
        },
        {
          page: 2,
          lines: [
            "1. Quality IEC Constancy Noise OK....3",
            "2. Quality IEC Constancy Homogeneity NOT OK....4",
          ],
        },
        {
          page: 3,
          lines: [
            "1. Quality IEC Constancy Noise",
            "Test: Body mode",
            "Voltage 120 kV",
            "Results for System A",
            "Slice 1 3.8 HU",
            "Tolerance 2.5 ... 4.4 HU",
          ],
        },
      ],
      "synthetic.pdf",
      1,
    ),
    id: "synthetic-native-report",
    contentDigest: digest(bytes),
    identity: {
      state: "assigned" as const,
      unitId: unit.id,
      archiveRoot: unit.archiveRoot,
      printed: [],
    },
  };
  const relative = path.join(unit.archiveRoot, "2026", "12", "Daily_QA", "synthetic.pdf"),
    pdf = path.join(library, relative);
  if (!options.empty) {
    fs.mkdirSync(path.dirname(pdf), { recursive: true });
    fs.writeFileSync(pdf, bytes);
    h.native.catalog.save({
      reportId: report.id,
      report,
      target: pdf,
      bytes,
      source: "a".repeat(64) + ":" + "b".repeat(64),
      binding: {
        sourceId: source.id,
        unitId: unit.id,
        bindingRevision: source.bindingRevision,
        relativePath: "synthetic.pdf",
      },
    });
  }
  const owner = {},
    live = new Set([owner]);
  let now = 0;
  const engine: Engine = createPortableCapture({
    libraryRoot: () => library,
    settingsPath: h.native.settingsPath,
    barrier: h.barrier,
    catalog: options.coldCatalog
      ? require("../../electron/catalog.cjs").createCatalog(() => library)
      : h.native.catalog,
    inbox: h.native.inboxStore,
    assertAvailable: async () => h.native.folderPicker.assertAvailable(),
    checkRequester: (requester: object) => {
      if (!live.has(requester)) throw Error("revoked");
    },
    clock: () => now,
  });
  async function close() {
    await engine.shutdown();
    h.cleanup();
  }
  async function begin() {
    return engine.beginCapture(owner);
  }
  async function readAll(b: Begin) {
    for (const member of b.members)
      await engine.readCaptureMember(owner, b.token, b.epoch, member.id);
  }
  return {
    h,
    unit,
    source,
    config,
    library,
    bytes,
    report,
    pdf,
    relative,
    owner,
    live,
    engine,
    begin,
    readAll,
    close,
    setTime: (value: number) => {
      now = value;
    },
  };
}
function tree(root: string) {
  const entries: Record<string, string> = {};
  function walk(dir: string) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, item.name);
      if (item.isDirectory()) walk(p);
      else if (item.isFile()) entries[path.relative(root, p)] = digest(fs.readFileSync(p));
      else entries[path.relative(root, p)] = "link";
    }
  }
  walk(root);
  return entries;
}
it("actual native stores retain hidden Inbox/legacy records, raw catalog IDs/occurrences and exact bytes through read+seal without writes", async () => {
  const f = await fixture();
  try {
    const ack = f.h.native.inboxStore.save(
      "invalid.pdf",
      "invalid-pdf",
      new Uint8Array([3, 4, 5]),
    )!;
    f.h.native.inboxStore.review(ack.id, ack.inboxToken);
    const legacy = f.h.native.inboxStore.save(
      "legacy.pdf",
      "pdf-read-failed",
      new Uint8Array([7, 8, 9]),
    )!;
    const file = path.join(f.library, "Review Inbox", legacy.id + ".json"),
      v = JSON.parse(fs.readFileSync(file, "utf8"));
    v.reviewed = true;
    fs.writeFileSync(file, JSON.stringify(v));
    expect(f.h.native.inboxStore.list()).toEqual([]);
    const before = tree(f.h.root),
      b = await f.begin();
    expect(b.inbox.map((i) => i.entry.id).sort()).toEqual([ack.id, legacy.id].sort());
    expect(b.acknowledgements).toHaveLength(1);
    expect(b.catalog[0]!.record.report).toEqual(f.report);
    expect(b.catalog[0]!.record.path).toBe(f.relative);
    const original = structuredClone(b);
    b.catalog[0]!.record.path = "caller mutation";
    for (const member of b.members) {
      const result = await f.engine.readCaptureMember(f.owner, b.token, b.epoch, member.id);
      expect(digest(result.bytes)).toBe(member.sha256);
      result.bytes.fill(0);
    }
    expect(
      await f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
    ).toMatchObject({ nativeVerified: true, backupComplete: false, alreadyFinished: false });
    expect(
      await f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
    ).toMatchObject({ alreadyFinished: true });
    expect(original.catalog[0]!.record.path).toBe(f.relative);
    expect(tree(f.h.root)).toEqual(before);
  } finally {
    await f.close();
  }
});
it("same content distinct catalog reports stay distinct and empty native absence creates nothing", async () => {
  const f = await fixture(),
    empty = await fixture({ empty: true });
  try {
    f.h.native.catalog.save({
      reportId: "second-physical-report",
      report: { ...f.report, id: "second-physical-report" },
      target: f.pdf,
      bytes: f.bytes,
    });
    const b = await f.begin();
    expect(b.catalog).toHaveLength(2);
    await f.readAll(b);
    await expect(
      f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
    ).resolves.toMatchObject({ nativeVerified: true });
    const before = tree(empty.h.root),
      e = await empty.begin();
    expect(e.members).toEqual([]);
    await empty.engine.finishCapture(empty.owner, e.token, e.epoch, e.inventoryDigest);
    expect(tree(empty.h.root)).toEqual(before);
    expect(fs.existsSync(empty.library)).toBe(false);
  } finally {
    await f.close();
    await empty.close();
  }
});
it.each([
  "orphan-pdf",
  "partial-inbox",
  "orphan-ack",
  "unknown-catalog",
  "damaged-catalog",
  "unsupported-field",
  "stale-cache",
  "residual-setup",
  "foreign-history",
  "damaged-ack",
  "pending-ack",
])("strict inventory refuses %s without repair/filtering", async (kind) => {
  const f = await fixture();
  try {
    const catalog = path.join(f.library, ".catalog", digest(f.report.id) + ".json");
    if (kind === "orphan-pdf") fs.writeFileSync(path.join(f.library, "orphan.pdf"), f.bytes);
    if (kind === "partial-inbox") {
      fs.mkdirSync(path.join(f.library, "Review Inbox"));
      fs.writeFileSync(path.join(f.library, "Review Inbox", "c".repeat(64) + ".pdf"), "incomplete");
    }
    if (kind === "orphan-ack" || kind === "damaged-ack") {
      const dir = path.join(f.library, "Review Inbox", ".recovery-acks");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "c".repeat(64) + ".json"),
        kind === "damaged-ack"
          ? "{"
          : JSON.stringify({
              version: 1,
              id: "c".repeat(64),
              token: "d".repeat(64),
              acknowledged: true,
            }),
      );
    }
    if (kind === "pending-ack") {
      const nativeFs: typeof import("node:fs") = require("node:fs");
      const ack = f.h.native.inboxStore.save("pending.pdf", "invalid-pdf", new Uint8Array([9, 1]))!;
      const unlink = nativeFs.unlinkSync;
      const denied = vi.spyOn(nativeFs, "unlinkSync").mockImplementation((file) => {
        if (String(file).endsWith(".json.pending")) throw Error("SYNTHETIC commit denied");
        return unlink(file);
      });
      try {
        expect(() => f.h.native.inboxStore.review(ack.id, ack.inboxToken)).toThrow();
      } finally {
        denied.mockRestore();
      }
      expect(
        f.h.native.inboxStore
          .list()
          .some(
            (entry) =>
              typeof entry === "object" && entry !== null && "id" in entry && entry.id === ack.id,
          ),
      ).toBe(true);
    }
    if (kind === "unknown-catalog")
      fs.writeFileSync(path.join(f.library, ".catalog", "unknown.tmp"), "unfinished");
    if (kind === "damaged-catalog") fs.writeFileSync(catalog, "{");
    if (["unsupported-field", "stale-cache", "foreign-history"].includes(kind)) {
      const v = JSON.parse(fs.readFileSync(catalog, "utf8"));
      if (kind === "unsupported-field") v.unrecognized = true;
      else if (kind === "foreign-history") v.path = "C:\\historical\\unchanged.pdf";
      else v.report.fileName = "changed.pdf";
      fs.writeFileSync(catalog, JSON.stringify(v));
    }
    if (kind === "residual-setup") fs.mkdirSync(path.join(f.library, ".ctqa-owned-orphan"));
    const before = tree(f.h.root);
    await expect(f.begin()).rejects.toThrow(/CAPTURE_/);
    await f.engine.shutdown();
    expect(tree(f.h.root)).toEqual(before);
  } finally {
    await f.close();
  }
});
it.each(["bytes", "catalog", "ack", "settings", "added", "removed", "renamed"])(
  "final inventory re-read refuses %s changed after all reads",
  async (kind) => {
    const f = await fixture();
    try {
      let ackFile = "";
      if (kind === "ack") {
        const a = f.h.native.inboxStore.save("synthetic.pdf", "invalid-pdf", new Uint8Array([1]))!;
        f.h.native.inboxStore.review(a.id, a.inboxToken);
        ackFile = path.join(
          f.library,
          "Review Inbox",
          ".recovery-acks",
          fs.readdirSync(path.join(f.library, "Review Inbox", ".recovery-acks"))[0]!,
        );
      }
      const b = await f.begin();
      await f.readAll(b);
      if (kind === "bytes") {
        const bytes = Buffer.from(f.bytes);
        bytes[12] = bytes[12] === 65 ? 66 : 65;
        fs.writeFileSync(f.pdf, bytes);
      }
      if (kind === "catalog") {
        const file = path.join(f.library, ".catalog", digest(f.report.id) + ".json");
        const v = JSON.parse(fs.readFileSync(file, "utf8"));
        v.report.fileName = "changed.pdf";
        fs.writeFileSync(file, JSON.stringify(v));
      }
      if (kind === "ack") fs.writeFileSync(ackFile, "{} ");
      if (kind === "settings") {
        const text = fs.readFileSync(f.h.native.settingsPath(), "utf8");
        fs.writeFileSync(f.h.native.settingsPath(), text + " ");
      }
      if (kind === "added") fs.writeFileSync(path.join(f.library, "new.pdf"), f.bytes);
      if (kind === "removed") fs.unlinkSync(f.pdf);
      if (kind === "renamed") fs.renameSync(f.pdf, f.pdf + ".renamed");
      const changed = tree(f.h.root);
      await expect(
        f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
      ).rejects.toThrow(/CAPTURE_/);
      await f.engine.shutdown();
      expect(tree(f.h.root)).toEqual(changed);
    } finally {
      await f.close();
    }
  },
);
it.each(["symlink", "hardlink", "oversize", "alias-root", "case-collision", "duplicate-listing"])(
  "shared native boundary refuses %s before output",
  async (kind) => {
    const f = await fixture();
    try {
      if (kind === "symlink") {
        fs.unlinkSync(f.pdf);
        fs.symlinkSync(path.join(f.source.path, "sentinel.txt"), f.pdf);
      }
      if (kind === "hardlink") fs.linkSync(f.pdf, path.join(f.h.root, "other-link"));
      if (kind === "oversize") fs.truncateSync(f.pdf, LIMITS.payload + 1);
      if (kind === "alias-root") {
        const moved = f.library + "-real";
        fs.renameSync(f.library, moved);
        fs.symlinkSync(moved, f.library);
      }
      if (kind === "case-collision" || kind === "duplicate-listing") {
        const alias = path.join(path.dirname(f.pdf), "SYNTHETIC.pdf");
        if (kind === "case-collision" && !fs.existsSync(alias)) {
          fs.writeFileSync(alias, f.bytes, { flag: "wx" });
        } else {
          // Case-insensitive volumes cannot create both filenames. Simulate a
          // network listing with a second spelling after the genuine entry.
          const openDir = fsp.opendir;
          let injected = false;
          vi.spyOn(fsp, "opendir").mockImplementation(async (location, options) => {
            const dir = await openDir(location, options);
            if (path.resolve(String(location)) === path.dirname(f.pdf)) {
              const read = dir.read.bind(dir);
              let duplicate: fs.Dirent | undefined;
              dir.read = (async () => {
                if (duplicate) {
                  const next = duplicate;
                  duplicate = undefined;
                  injected = true;
                  return next;
                }
                const entry = await read();
                if (entry?.name === path.basename(f.pdf))
                  duplicate = Object.assign(Object.create(entry), { name: path.basename(alias) });
                return entry;
              }) as typeof dir.read;
            }
            return dir;
          });
          await expect(f.begin()).rejects.toThrow("CAPTURE_PATH_COLLISION");
          expect(injected).toBe(true);
          return;
        }
        await expect(f.begin()).rejects.toThrow("CAPTURE_PATH_COLLISION");
        return;
      }
      await expect(f.begin()).rejects.toThrow(/CAPTURE_|containment/);
    } finally {
      await f.close();
    }
  },
);
it("tokens/epochs/member IDs are bound, duplicate/concurrent calls refuse and incomplete finish cannot publish", async () => {
  const f = await fixture();
  try {
    const b = await f.begin();
    await expect(f.begin()).rejects.toThrow("CAPTURE_BUSY");
    await expect(
      f.engine.readCaptureMember({}, b.token, b.epoch, b.members[0]!.id),
    ).rejects.toThrow("CAPTURE_TOKEN");
    await expect(
      f.engine.readCaptureMember(f.owner, b.token, b.epoch + 1, b.members[0]!.id),
    ).rejects.toThrow("CAPTURE_TOKEN");
    await expect(
      f.engine.readCaptureMember(f.owner, b.token, b.epoch, "../../file"),
    ).rejects.toThrow("CAPTURE_MEMBER");
    await expect(
      f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
    ).rejects.toThrow("CAPTURE_INCOMPLETE");
    const first = f.engine.readCaptureMember(f.owner, b.token, b.epoch, b.members[0]!.id);
    await expect(
      f.engine.readCaptureMember(f.owner, b.token, b.epoch, b.members[0]!.id),
    ).rejects.toThrow("CAPTURE_READ_BUSY");
    await first;
    await expect(
      f.engine.readCaptureMember(f.owner, b.token, b.epoch, b.members[0]!.id),
    ).rejects.toThrow("CAPTURE_MEMBER");
    await f.engine.cancelCapture(f.owner, b.token, b.epoch);
    await expect(
      f.engine.readCaptureMember(f.owner, b.token, b.epoch, b.members[0]!.id),
    ).rejects.toThrow("CAPTURE_TOKEN");
  } finally {
    await f.close();
  }
});
it("cancellation during deferred owned read rejects early but keeps native reservation until real handle cleanup", async () => {
  const f = await fixture(),
    gate = deferred(),
    entered = deferred();
  let closed = 0;
  try {
    const b = await f.begin(),
      open = fsp.open;
    vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args),
        read = handle.read.bind(handle),
        close = handle.close.bind(handle);
      handle.read = (async (...a: unknown[]) => {
        entered.release();
        await gate.promise;
        return (read as (...a: unknown[]) => unknown)(...a);
      }) as typeof handle.read;
      handle.close = async () => {
        closed++;
        await close();
      };
      return handle;
    });
    const read = f.engine.readCaptureMember(f.owner, b.token, b.epoch, b.members[0]!.id).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await entered.promise;
    const cancel = f.engine.cancelCapture(f.owner, b.token, b.epoch);
    expect(await read).toMatchObject({
      error: expect.objectContaining({ code: "CAPTURE_CANCELLED" }),
    });
    await expect(f.h.call("ctqa:compareSettings", null, null)).rejects.toThrow("WRITE_BUSY");
    expect(closed).toBe(0);
    gate.release();
    await cancel;
    expect(closed).toBe(1);
    const held = await f.h.barrier.reserve();
    held.release();
  } finally {
    gate.release();
    vi.restoreAllMocks();
    await f.close();
  }
});
it("requester revocation and elapsed overall deadline cannot revive a read or reservation", async () => {
  const f = await fixture();
  try {
    const b = await f.begin();
    f.live.delete(f.owner);
    await f.engine.revokeRequester(f.owner);
    await expect(
      f.engine.readCaptureMember(f.owner, b.token, b.epoch, b.members[0]!.id),
    ).rejects.toThrow("CAPTURE_TOKEN");
    f.live.add(f.owner);
    const next = await f.begin();
    f.setTime(LIMITS.sessionMs);
    await expect(
      f.engine.readCaptureMember(f.owner, next.token, next.epoch, next.members[0]!.id),
    ).rejects.toThrow("CAPTURE_TIMEOUT");
  } finally {
    await f.close();
  }
});
it("reader handles short reads and verifies EOF; cancellation/fstat/refusal always close owned handle", async () => {
  const f = await fixture();
  try {
    const context = await createBoundedFileContext(f.library),
      open = fsp.open;
    let closed = 0;
    vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args),
        read = handle.read.bind(handle),
        close = handle.close.bind(handle);
      handle.read = (async (buffer: Buffer, offset: number, length: number, position: number) =>
        read(buffer, offset, Math.min(length, 3), position)) as typeof handle.read;
      handle.close = async () => {
        closed++;
        await close();
      };
      return handle;
    });
    const read = await readBoundedFile(context, f.pdf, { maxBytes: LIMITS.payload });
    expect(read.bytes).toEqual(f.bytes);
    expect(closed).toBe(1);
    await expect(readBoundedFile(context, f.pdf, { maxBytes: 1 })).rejects.toThrow(
      "CAPTURE_FILE_LIMIT",
    );
    expect(closed).toBe(1);
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});

it.each(["truncate", "replace", "device", "EOF", "read-error", "parent", "parent-identity"])(
  "shared reader rejects %s during owned handle lifetime and closes it",
  async (kind) => {
    const f = await fixture();
    try {
      const context = await createBoundedFileContext(f.library),
        open = fsp.open;
      let closed = 0,
        parentChanged = false;
      vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
        const handle = await open(...args),
          close = handle.close.bind(handle),
          read = handle.read.bind(handle),
          stat = handle.stat.bind(handle);
        handle.close = async () => {
          closed++;
          await close();
        };
        if (kind === "truncate") fs.truncateSync(f.pdf, 1);
        if (kind === "replace") {
          fs.renameSync(f.pdf, f.pdf + ".old");
          fs.writeFileSync(f.pdf, f.bytes);
        }
        if (kind === "parent" || kind === "parent-identity") {
          // Windows locks the parent of the open PDF. Change the identity
          // observed on recheck instead, keeping the real file handle open.
          if (kind === "parent" && process.platform !== "win32") {
            fs.renameSync(path.dirname(f.pdf), path.dirname(f.pdf) + ".old");
            fs.mkdirSync(path.dirname(f.pdf));
            fs.writeFileSync(f.pdf, f.bytes);
          } else {
            const ids = require("../../electron/fs-identity.cjs") as {
              lstat: (file: string) => Promise<{ ino: string }>;
            };
            const lstat = ids.lstat;
            vi.spyOn(ids, "lstat").mockImplementation(async (file) => {
              const info = await lstat(file);
              if (file === path.dirname(f.pdf)) {
                parentChanged = true;
                info.ino = info.ino === "fs1:1" ? "fs1:2" : "fs1:1";
              }
              return info;
            });
          }
        }
        if (kind === "device")
          handle.stat = (async (...args: Parameters<typeof handle.stat>) => {
            const value = await stat(...args);
            value.dev++;
            return value;
          }) as typeof handle.stat;
        if (kind === "EOF" || kind === "read-error")
          handle.read = (async (
            buffer: Buffer,
            offset: number,
            length: number,
            position: number,
          ) => {
            if (kind === "read-error") throw Error("Synthetic read refusal");
            if (position === f.bytes.length) return { bytesRead: 1, buffer };
            return read(buffer, offset, length, position);
          }) as typeof handle.read;
        return handle;
      });
      await expect(readBoundedFile(context, f.pdf, { maxBytes: LIMITS.payload })).rejects.toThrow();
      if (kind === "parent-identity" || (kind === "parent" && process.platform === "win32"))
        expect(parentChanged).toBe(true);
      expect(closed).toBe(1);
    } finally {
      vi.restoreAllMocks();
      await f.close();
    }
  },
);
it.each(["metadata", "ack", "depth"])(
  "rejects %s resource excess before heavy reads/parsing",
  async (kind) => {
    const f = await fixture();
    try {
      if (kind === "metadata")
        fs.truncateSync(
          path.join(f.library, ".catalog", digest(f.report.id) + ".json"),
          LIMITS.metadata + 1,
        );
      if (kind === "ack") {
        const dir = path.join(f.library, "Review Inbox", ".recovery-acks");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "e".repeat(64) + ".json");
        fs.writeFileSync(file, " ");
        fs.truncateSync(file, LIMITS.ack + 1);
      }
      if (kind === "depth") {
        let dir = path.join(f.library, f.unit.archiveRoot);
        for (let i = 0; i < 33; i++) {
          dir = path.join(dir, "nested");
          fs.mkdirSync(dir);
        }
      }
      await expect(f.begin()).rejects.toThrow(/CAPTURE_/);
    } finally {
      await f.close();
    }
  },
);
it("ten-second admission timeout rejects but keeps reservation closed until admitted native work settles", async () => {
  const f = await fixture(),
    gate = deferred(),
    entered = deferred();
  const writer = f.h.barrier.run(async () => {
    entered.release();
    await gate.promise;
  });
  await entered.promise;
  vi.useFakeTimers();
  try {
    const begin = f.begin().then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(LIMITS.admissionMs);
    expect(await begin).toMatchObject({
      error: expect.objectContaining({ code: "CAPTURE_ADMISSION_TIMEOUT" }),
    });
    await expect(f.h.call("ctqa:compareSettings", null, null)).rejects.toThrow("WRITE_BUSY");
    gate.release();
    await writer;
    await f.engine.shutdown();
    const held = await f.h.barrier.reserve();
    held.release();
  } finally {
    gate.release();
    await writer;
    vi.useRealTimers();
    await f.close();
  }
});
it("pending/corrupt native setup and active folder leases refuse capture through actual native authorities", async () => {
  const f = await fixture();
  try {
    const scan = (await f.h.call("ctqa:startFolderScan", f.source)) as { ok: boolean; id: string };
    expect(scan.ok).toBe(true);
    await expect(f.begin()).rejects.toThrow(/CAPTURE_|folder scan/);
    await f.engine.shutdown();
    await f.h.call("ctqa:endFolderScan", scan.id);
    fs.writeFileSync(path.join(f.h.profile, "ctqa-setup-journal.json"), "{");
    await expect(f.begin()).rejects.toThrow(/CAPTURE_|paused/);
  } finally {
    await f.close();
  }
});

it("strict catalog compares actual loaded nested records as well as remembered disk bytes", async () => {
  const f = await fixture();
  try {
    const before = tree(f.h.root);
    const cached = f.h.native.catalog.reports("ctqa://app/") as {
      measurements: { value: number }[];
    }[];
    cached[0]!.measurements[0]!.value++;
    await expect(f.begin()).rejects.toMatchObject({
      code: "CAPTURE_INVENTORY_BLOCKED",
      blockers: expect.arrayContaining(["catalog-cache-stale"]),
    });
    await f.engine.shutdown();
    expect(tree(f.h.root)).toEqual(before);
  } finally {
    await f.close();
  }
});
it("a file changed between enumeration stat and bounded read is refused before metadata/result publication", async () => {
  const f = await fixture();
  try {
    const lstat = fsp.lstat;
    let changed = false,
      observations = 0;
    vi.spyOn(fsp, "lstat").mockImplementation((async (...args: Parameters<typeof fsp.lstat>) => {
      const value = await lstat(...args);
      // After the first exact observation, before the bounded read.
      if (String(args[0]) === f.pdf && ++observations === 1 && !changed) {
        changed = true;
        fs.appendFileSync(f.pdf, "growth");
      }
      return value;
    }) as typeof fsp.lstat);
    await expect(f.begin()).rejects.toThrow("CAPTURE_MEMBER_CHANGED");
    expect(changed).toBe(true);
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});
it("final seal actually rehashes returned file bytes even when path/stats are unchanged", async () => {
  const f = await fixture();
  try {
    const b = await f.begin();
    await f.readAll(b);
    const before = tree(f.h.root),
      open = fsp.open;
    let corrupted = 0;
    vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args);
      if (String(args[0]) === f.pdf) {
        const read = handle.read.bind(handle);
        handle.read = (async (buffer: Buffer, offset: number, length: number, position: number) => {
          const result = await read(buffer, offset, length, position);
          if (result.bytesRead && position === 0) {
            buffer[offset] = buffer[offset] === 65 ? 66 : 65;
            corrupted++;
          }
          return result;
        }) as typeof handle.read;
      }
      return handle;
    });
    await expect(
      f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
    ).rejects.toThrow("CAPTURE_FINAL_CHANGED");
    expect(corrupted).toBe(1);
    expect(tree(f.h.root)).toEqual(before);
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});
it("an internal native generation change during reservation cannot seal", async () => {
  const f = await fixture();
  const stopObserving = observeIdentityConditions();
  let reserved!: Awaited<ReturnType<typeof f.h.barrier.reserve>>;
  try {
    const reserve = f.h.barrier.reserve.bind(f.h.barrier);
    vi.spyOn(f.h.barrier, "reserve").mockImplementation(async () => {
      reserved = await reserve();
      return reserved;
    });
    const b = await f.begin();
    await f.readAll(b);
    await reserved.run(async () => {});
    await expect(
      f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
    ).rejects.toThrow("CAPTURE_GENERATION_CHANGED");
  } finally {
    stopObserving();
    vi.restoreAllMocks();
    await f.close();
  }
});
it("directory enumeration stops at the fixed count and preserves all fabricated entries", async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < LIMITS.directories; i++) fs.mkdirSync(path.join(f.library, "empty-" + i));
    await expect(f.begin()).rejects.toThrow("CAPTURE_DIRECTORY_LIMIT");
    expect(fs.readdirSync(f.library)).toHaveLength(LIMITS.directories + 2);
  } finally {
    await f.close();
  }
}, 20000);

it.each(["identity", "occurrences", "scopedSources"])(
  "cold native inventory refuses supplied falsy %s metadata instead of treating it as absent",
  async (field) => {
    const f = await fixture({ coldCatalog: true });
    try {
      const file = path.join(f.library, ".catalog", digest(f.report.id) + ".json"),
        record = JSON.parse(fs.readFileSync(file, "utf8"));
      if (field === "identity") record.report.identity = false;
      else record[field] = field === "occurrences" ? null : 0;
      fs.writeFileSync(file, JSON.stringify(record));
      const before = tree(f.h.root);
      await expect(f.begin()).rejects.toMatchObject({
        code: "CAPTURE_INVENTORY_BLOCKED",
        blockers: expect.arrayContaining(["catalog-unsupported-metadata"]),
      });
      await f.engine.shutdown();
      expect(tree(f.h.root)).toEqual(before);
    } finally {
      await f.close();
    }
  },
);

it.each(["measurement", "unit-reference"])(
  "last synchronous cache check refuses a late %s mutation during final Inbox read",
  async (mutation) => {
    const f = await fixture(),
      gate = deferred(),
      entered = deferred();
    const stopObserving = mutation === "unit-reference" ? observeIdentityConditions() : () => {};
    let finishing: Promise<unknown> | undefined;
    try {
      const entry = f.h.native.inboxStore.save(
        "synthetic.pdf",
        "invalid-pdf",
        new Uint8Array([21, 22, 23]),
      )!;
      const inboxPdf = path.join(f.library, "Review Inbox", entry.id + ".pdf");
      const b = await f.begin();
      await f.readAll(b);
      const before = tree(f.h.root),
        generation = f.h.barrier.generation;
      const cached = f.h.native.catalog.reports("ctqa://app/") as {
        measurements: { value: number }[];
        identity: { unitId: string };
      }[];
      const strict = f.h.native.catalog.strictInventory.bind(f.h.native.catalog),
        open = fsp.open;
      let comparisons = 0,
        closed = 0,
        deferredRead = false;
      vi.spyOn(f.h.native.catalog, "strictInventory").mockImplementation((artifacts) => {
        comparisons++;
        return strict(artifacts);
      });
      vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
        const handle = await open(...args);
        if (String(args[0]) === inboxPdf && comparisons === 1 && !deferredRead) {
          deferredRead = true;
          const read = handle.read.bind(handle),
            close = handle.close.bind(handle);
          handle.read = (async (...a: unknown[]) => {
            entered.release();
            await gate.promise;
            return (read as (...a: unknown[]) => unknown)(...a);
          }) as typeof handle.read;
          handle.close = async () => {
            closed++;
            await close();
          };
        }
        return handle;
      });
      finishing = f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest).then(
        (result) => ({ result }),
        (error) => ({ error }),
      );
      if (mutation === "unit-reference")
        await Promise.race([
          entered.promise,
          finishing.then((outcome) => {
            const code =
              typeof outcome === "object" && outcome !== null && "error" in outcome
                ? (outcome.error as { code?: unknown })?.code
                : undefined;
            throw new Error(
              "DIAGNOSTIC_FINISH_BEFORE_GATE:" +
                (typeof code === "string" && /^CAPTURE_[A-Z_]+$/.test(code)
                  ? code
                  : "UNEXPECTED_SETTLEMENT"),
            );
          }),
        ]);
      else await entered.promise;
      expect(comparisons).toBe(1);
      expect(closed).toBe(0);
      if (mutation === "measurement") cached[0]!.measurements[0]!.value++;
      else cached[0]!.identity.unitId = "unit-" + "f".repeat(64);
      expect(tree(f.h.root)).toEqual(before);
      expect(f.h.barrier.generation).toBe(generation);
      gate.release();
      expect(await finishing).toMatchObject({
        error: expect.objectContaining({
          code: "CAPTURE_INVENTORY_BLOCKED",
          blockers: expect.arrayContaining(["catalog-cache-stale"]),
        }),
      });
      expect(comparisons).toBe(2);
      expect(closed).toBe(1);
      await f.engine.shutdown();
      const held = await f.h.barrier.reserve();
      held.release();
      expect(tree(f.h.root)).toEqual(before);
      // Refusal preserves the actual conflicting cache, not a repaired clone.
      const retained = f.h.native.catalog.reports("ctqa://app/") as typeof cached;
      if (mutation === "measurement")
        expect(retained[0]!.measurements[0]!.value).toBe(cached[0]!.measurements[0]!.value);
      else expect(retained[0]!.identity.unitId).toBe(cached[0]!.identity.unitId);
    } finally {
      gate.release();
      await finishing;
      stopObserving();
      vi.restoreAllMocks();
      await f.close();
    }
  },
);
const unsupportedCatalogShapes: [string, unknown][] = [
  ["software", { unexpected: true }],
  ["software", null],
  ["software", false],
  ["software", 0],
  ["software", ""],
  ["contentVariantOf", { unexpected: true }],
  ["contentVariantOf", null],
  ["contentVariantOf", false],
  ["contentVariantOf", [{}]],
  ["contentVariantOf", [""]],
  ["contentDigest", false],
  ["contentDigest", null],
  ["contentDigest", 0],
  ["contentDigest", ""],
  ["contentDigest", {}],
  ["contentDigest", "invalid"],
  ["importRelativePath", {}],
  ["importRelativePath", null],
  ["autoFiled", {}],
  ["autoFiled", null],
  ["extractionIncomplete", 0],
  ["program", {}],
  ["parserRevision", {}],
  ["parserRevision", null],
  ["source", {}],
  ["extractionNotes", {}],
  ["extractionNotes", [{}]],
  ["sizeKb", {}],
  ["confidence", {}],
  ["needsReview", {}],
];
it.each(unsupportedCatalogShapes)(
  "cold cache rejects unsupported supplied %s shape %# before outward inventory",
  async (field, value) => {
    const f = await fixture({ coldCatalog: true });
    try {
      const file = path.join(f.library, ".catalog", digest(f.report.id) + ".json"),
        record = JSON.parse(fs.readFileSync(file, "utf8"));
      record.report[field] = value;
      fs.writeFileSync(file, JSON.stringify(record));
      const before = tree(f.h.root);
      let published: unknown;
      const result = await f.begin().then(
        (v) => {
          published = v;
          return { published: true };
        },
        (error) => ({ error }),
      );
      expect(result).toMatchObject({
        error: expect.objectContaining({
          code: "CAPTURE_INVENTORY_BLOCKED",
          blockers: expect.arrayContaining(["catalog-unsupported-metadata"]),
        }),
      });
      expect(published).toBeUndefined();
      await f.engine.shutdown();
      expect(tree(f.h.root)).toEqual(before);
    } finally {
      await f.close();
    }
  },
);
interface CatalogShapeFixture {
  measurements: { mode?: unknown; kernel?: unknown }[];
  identity: { printed?: unknown; evidenceIncomplete?: unknown; mappingRefs?: unknown };
}
it.each([
  [
    "measurement mode",
    (r: CatalogShapeFixture) => {
      r.measurements[0]!.mode = { unexpected: true };
    },
  ],
  [
    "measurement kernel",
    (r: CatalogShapeFixture) => {
      r.measurements[0]!.kernel = null;
    },
  ],
  [
    "identity evidence",
    (r: CatalogShapeFixture) => {
      r.identity.printed = [{ kind: "serial", value: { unexpected: true }, page: 1 }];
    },
  ],
  [
    "identity optional flag",
    (r: CatalogShapeFixture) => {
      r.identity.evidenceIncomplete = { unexpected: true };
    },
  ],
  [
    "mapping provenance",
    (r: CatalogShapeFixture) => {
      r.identity.mappingRefs = [
        {
          id: "mapping-1",
          revision: 1,
          provenance: { kind: "legacy-configured", page: { unexpected: true } },
        },
      ];
    },
  ],
] as const)(
  "cold cache rejects unsupported nested %s without cache masking",
  async (_label, mutate) => {
    const f = await fixture({ coldCatalog: true });
    try {
      const file = path.join(f.library, ".catalog", digest(f.report.id) + ".json"),
        record = JSON.parse(fs.readFileSync(file, "utf8"));
      mutate(record.report);
      fs.writeFileSync(file, JSON.stringify(record));
      const before = tree(f.h.root);
      await expect(f.begin()).rejects.toMatchObject({
        code: "CAPTURE_INVENTORY_BLOCKED",
        blockers: expect.arrayContaining(["catalog-unsupported-metadata"]),
      });
      await f.engine.shutdown();
      expect(tree(f.h.root)).toEqual(before);
    } finally {
      await f.close();
    }
  },
);
it.each([false, true])(
  "cold supported optional primitives and legacy absence survive exact native seal (legacy=%s)",
  async (legacy) => {
    const f = await fixture({ coldCatalog: true });
    try {
      const file = path.join(f.library, ".catalog", digest(f.report.id) + ".json"),
        record = JSON.parse(fs.readFileSync(file, "utf8"));
      if (legacy) {
        for (const key of [
          "software",
          "contentVariantOf",
          "contentDigest",
          "importRelativePath",
          "program",
          "parserRevision",
          "autoFiled",
          "extractionNotes",
          "extractionIncomplete",
          "source",
        ])
          delete record.report[key];
      } else
        Object.assign(record.report, {
          software: "syngo CT VB30A",
          contentVariantOf: ["unchanged-variant-reference"],
          contentDigest: digest(f.bytes),
          importRelativePath: "",
          autoFiled: false,
          extractionIncomplete: false,
          extractionNotes: [""],
          parserRevision: 2,
          source: "uploaded",
        });
      fs.writeFileSync(file, JSON.stringify(record));
      const before = tree(f.h.root),
        b = await f.begin();
      expect(b.catalog[0]!.record.report).toEqual(record.report);
      expect((b.catalog[0]!.record.report as { printedStatus: string }).printedStatus).toBe(
        "NOT OK",
      );
      await f.readAll(b);
      await expect(
        f.engine.finishCapture(f.owner, b.token, b.epoch, b.inventoryDigest),
      ).resolves.toMatchObject({ nativeVerified: true, backupComplete: false });
      expect(tree(f.h.root)).toEqual(before);
    } finally {
      await f.close();
    }
  },
);

it.each(["queued", "committed"])(
  "Inbox acknowledgement requester revocation at %s respects its commit boundary",
  async (phase) => {
    const f = await fixture();
    try {
      const entry = f.h.native.inboxStore.save(
        "revocation.pdf",
        "invalid-pdf",
        new Uint8Array([8, 2]),
      )!;
      const nativeFs: typeof import("node:fs") = require("node:fs");
      const unlink = nativeFs.unlinkSync;
      let committed = false;
      const commit = vi.spyOn(nativeFs, "unlinkSync").mockImplementation((file) => {
        const result = unlink(file);
        if (String(file).endsWith(".json.pending")) {
          committed = true;
          if (phase === "committed") f.h.revoke();
        }
        return result;
      });
      try {
        const operation = f.h.bridge.reviewFailedImport(entry.id, entry.inboxToken);
        if (phase === "queued") {
          f.h.revoke();
          await expect(operation).rejects.toThrow(/requester changed/);
          expect(committed).toBe(false);
          expect(
            f.h.native.inboxStore
              .list()
              .some(
                (item) =>
                  typeof item === "object" && item !== null && "id" in item && item.id === entry.id,
              ),
          ).toBe(true);
        } else {
          await expect(operation).resolves.toBeUndefined();
          expect(committed).toBe(true);
          expect(f.h.native.inboxStore.list()).toEqual([]);
        }
      } finally {
        commit.mockRestore();
      }
    } finally {
      await f.close();
    }
  },
);
