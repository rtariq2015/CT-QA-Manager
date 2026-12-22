import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { newUnit, newSource } from "./qa-identity";
import { createSetupDraft, editSetupDraft } from "./qa-setup";
import { buildSettingsJson, DEFAULT, normalizeConfig, parseSettingsJson } from "./qa-settings";
import { linkPortableFolders } from "./qa-portable-folders";

const { portableFolder } = createRequire(import.meta.url)("../../electron/portable-folder.cjs");
const unit = newUnit("Synthetic", "xcite");
const source = newSource(unit, "E:\\Reports\\Room 1", "local");
const network = newSource(unit, "K:\\Reports", "network");
const config = normalizeConfig({
  ...DEFAULT,
  schemaVersion: 2,
  units: [unit],
  sources: [source, network],
  assignments: {},
});
afterEach(() => {
  Reflect.deleteProperty(window, "ctqaDesktop");
});
function fixture() {
  let program = "E:\\Program";
  const stat = { dev: 44n, ino: 981n, isDirectory: () => true, isSymbolicLink: () => false };
  const io = {
    stat: async () => stat,
    lstat: vi.fn(async (_path: string) => stat),
    realpath: async (file: string) => file,
  };
  const check = vi.fn((s) => portableFolder(program, s, io, "C:"));
  Object.assign(window, { ctqaDesktop: { portableFolder: check } });
  return {
    check,
    stat,
    io,
    move: (letter: string) => {
      program = letter + ":\\Program";
    },
  };
}
it("round trips a local identity, changes only the drive and increments its revision once", async () => {
  const f = fixture();
  const linked = await linkPortableFolders(config, false);
  expect(linked.sources[0]!.portableFolderId).toMatch(/^[0-9a-f]{64}$/);
  const restored = parseSettingsJson(buildSettingsJson(linked));
  f.move("F");
  f.io.lstat.mockClear();
  const next = await linkPortableFolders(restored, true);
  expect(next.sources[0]).toMatchObject({
    path: "F:\\Reports\\Room 1",
    bindingRevision: 2,
    unitId: unit.id,
  });
  expect(next.sources[1]).toEqual(restored.sources[1]);
  expect(f.io.lstat.mock.calls.every(([name]) => name.startsWith("F:"))).toBe(true);
  expect(await linkPortableFolders(next, true)).toEqual(next);
  expect(f.check.mock.calls.every(([s]) => s.kind === "local")).toBe(true);
});
it("refuses guesses, unrelated media, replacement folders, links, network and traversal", async () => {
  const f = fixture();
  const linked = await linkPortableFolders(config, true);
  const saved = linked.sources[0]!;
  f.move("F");
  expect(await f.check(source)).toBeNull();
  expect(await f.check(network)).toBeNull();
  expect(await f.check({ ...source, path: "F:\\..\\Test" })).toBeNull();
  f.stat.dev++;
  expect(await f.check(saved)).toBeNull();
  expect(await linkPortableFolders(linked, true)).toEqual(linked);
  f.stat.dev--;
  f.stat.ino++;
  expect(await f.check(saved)).toBeNull();
  f.stat.ino--;
  f.stat.isSymbolicLink = () => true;
  expect(await f.check(saved)).toBeNull();
  f.move("C");
  expect(await f.check({ ...source, path: "C:\\Reports" })).toBeNull();
});
it("drops the remembered identity only on manual folder choice or a changed binding", async () => {
  fixture();
  const linked = await linkPortableFolders(config, true);
  const draft = createSetupDraft(linked);
  expect(editSetupDraft(draft, { dueDay: 11 }).value.sources[0]!.portableFolderId).toBeTruthy();
  expect(
    editSetupDraft(draft, { sources: linked.sources }, source.id).value.sources[0]!
      .portableFolderId,
  ).toBeUndefined();
  expect(
    editSetupDraft(draft, { sources: [{ ...linked.sources[0]!, path: "E:\\new" }] }).value
      .sources[0]!.portableFolderId,
  ).toBeUndefined();
});
