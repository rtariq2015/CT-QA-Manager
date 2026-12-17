import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, it } from "vitest";
import { nativeCaptureHarness } from "@/test/native-capture-harness";
import { DEFAULT, normalizeConfig, buildSettingsJson } from "./qa-settings";
import { newSource, newUnit } from "./qa-identity";
const require = createRequire(import.meta.url);
const { createWriteBarrier } = require("../../electron/write-barrier.cjs");
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
}
it("counts queued work immediately, serializes whole lifetimes, and never releases active reservation", async () => {
  const barrier = createWriteBarrier(),
    gate = deferred(),
    entered = deferred(),
    order: string[] = [];
  const first = barrier.run(async () => {
    order.push("first");
    entered.release();
    await gate.promise;
    order.push("settled");
  });
  const second = barrier.run(async () => {
    order.push("second");
  });
  expect(barrier.pending).toBe(2);
  await entered.promise;
  const reservation = barrier.reserve();
  await expect(barrier.run(async () => {})).rejects.toThrow("WRITE_BUSY");
  gate.release();
  await Promise.all([first, second]);
  const owner = await reservation;
  const running = owner.run(async () => {
    await Promise.resolve();
    expect(() => owner.release()).toThrow("WRITE_BUSY");
  });
  await running;
  owner.release();
  expect(order).toEqual(["first", "settled", "second"]);
});
it("actual main tracks pending handler before queue; reserved direct settings/PDF/Inbox calls refuse with unchanged bytes", async () => {
  const h = nativeCaptureHarness(),
    gate = deferred(),
    entered = deferred();
  const config = normalizeConfig({ ...DEFAULT, sources: [] }),
    text = buildSettingsJson(config);
  const blocking = h.barrier.run(async () => {
    entered.release();
    await gate.promise;
  });
  await entered.promise;
  const settings = h.call("ctqa:compareSettings", null, text);
  expect(h.barrier.pending).toBe(2);
  const reserve = h.barrier.reserve();
  gate.release();
  await blocking;
  await settings;
  const held = await reserve;
  try {
    const before = fs.readFileSync(path.join(h.profile, "Settings.json"));
    for (const [channel, args] of [
      ["ctqa:compareSettings", [text, null]],
      ["ctqa:saveCopy", ["synthetic.pdf", new Uint8Array([1, 2])]],
      ["ctqa:saveFailedImport", ["synthetic.pdf", "pdf-read-failed", new Uint8Array([1])]],
      ["ctqa:reviewFailedImport", ["unknown", "unknown"]],
      ["ctqa:startFolderScan", [{}]],
      ["ctqa:recoverSetup", [null]],
    ] as const)
      await expect(h.call(channel, ...args)).rejects.toThrow("WRITE_BUSY");
    expect(fs.readFileSync(path.join(h.profile, "Settings.json"))).toEqual(before);
    expect(fs.existsSync(path.join(h.profile, "QA Library"))).toBe(false);
    await expect(h.call("ctqa:endFolderScan", "absent")).resolves.toBeUndefined();
    await expect(h.call("ctqa:cancelSetup", "absent", null)).resolves.toBeDefined();
  } finally {
    held.release();
    h.cleanup();
  }
});
it("actual setup recovery excludes its maintenance request from drain; actual folder lease blocks reservation but end remains available", async () => {
  const h = nativeCaptureHarness();
  try {
    const folder = path.join(h.root, "intake");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "sentinel.txt"), "retained");
    const unit = newUnit("Synthetic Drive", "drive"),
      source = newSource(unit, folder);
    const config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [unit],
      sources: [source],
      assignments: {},
    });
    await h.call("ctqa:compareSettings", null, buildSettingsJson(config));
    await expect(
      h.call("ctqa:recoverSetup", { settings: null, filings: null }),
    ).resolves.toBeDefined();
    const scan = (await h.call("ctqa:startFolderScan", source)) as { ok: boolean; id: string };
    expect(scan.ok).toBe(true);
    await expect(h.barrier.reserve()).rejects.toThrow("folder scan active");
    await h.call("ctqa:endFolderScan", scan.id);
    const held = await h.barrier.reserve();
    held.release();
    expect(fs.readFileSync(path.join(folder, "sentinel.txt"), "utf8")).toBe("retained");
  } finally {
    h.cleanup();
  }
});
it("queued actual native handler rechecks requester revocation before any write", async () => {
  const h = nativeCaptureHarness(),
    gate = deferred(),
    entered = deferred();
  const first = h.barrier.run(async () => {
    entered.release();
    await gate.promise;
  });
  await entered.promise;
  const queued = h.call(
    "ctqa:compareSettings",
    null,
    buildSettingsJson(normalizeConfig({ ...DEFAULT, sources: [] })),
  );
  h.revoke();
  gate.release();
  try {
    await first;
    await expect(queued).rejects.toThrow(/requester changed/);
    expect(fs.existsSync(path.join(h.profile, "Settings.json"))).toBe(false);
  } finally {
    gate.release();
    await first;
    h.cleanup();
  }
});
it("runs alongside work outside the queue, but a reservation waits for it", async () => {
  const barrier = createWriteBarrier(),
    gate = deferred(),
    order: string[] = [];
  const opening = barrier.run(
    async () => {
      await gate.promise;
      order.push("opened");
    },
    { alongside: true },
  );
  await barrier.run(async () => void order.push("saved"));
  const reservation = barrier.reserve().then((held: { release(): void }) => {
    order.push("reserved");
    held.release();
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(order).toEqual(["saved"]);
  gate.release();
  await Promise.all([opening, reservation]);
  expect(order).toEqual(["saved", "opened", "reserved"]);
});
it("keeps saving while a scan start waits for another scanner's unreachable folder", async () => {
  const offline = deferred();
  let waiting = false;
  const h = nativeCaptureHarness({
    realpath: async (folder) => {
      if (folder !== "/synthetic/offline") return fs.realpathSync(folder);
      if (waiting) await offline.promise;
      throw new Error("SYNTHETIC_OFFLINE");
    },
  });
  try {
    const folder = path.join(h.root, "intake");
    fs.mkdirSync(folder);
    const units = [newUnit("Synthetic A", "drive"), newUnit("Synthetic B", "edge")],
      source = newSource(units[0]!, folder);
    const config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units,
      sources: [source, newSource(units[1]!, "/synthetic/offline")],
      assignments: {},
    });
    await h.call("ctqa:compareSettings", null, buildSettingsJson(config));
    waiting = true;
    let started = false;
    const start = h.call("ctqa:startFolderScan", source).finally(() => (started = true));
    await h.call("ctqa:saveFailedImport", "synthetic.pdf", "pdf-read-failed", new Uint8Array([1]));
    expect(started).toBe(false);
    // A copy of the whole workspace still waits for the scan start, then refuses.
    const reservation = h.barrier.reserve();
    await expect(h.call("ctqa:startFolderScan", source)).rejects.toThrow("WRITE_BUSY");
    offline.release();
    expect(await start).toMatchObject({ ok: true });
    await expect(reservation).rejects.toThrow("folder scan active");
  } finally {
    offline.release();
    h.cleanup();
  }
});
