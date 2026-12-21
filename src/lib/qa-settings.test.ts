import { describe, expect, it } from "vitest";
import {
  buildSettingsJson,
  parseSettingsJson,
  kindOf,
  normalizeConfig,
  configuredScanners,
  folderMatches,
  folderRows,
  unmatchedFolders,
  DEFAULT,
  type Config,
  type OpenedFolder,
  type Source,
} from "./qa-settings";

const cfg = (sources: Source[]): Config => normalizeConfig({ ...DEFAULT, sources });
const parse = (text: string) =>
  JSON.parse(text) as {
    Sources: {
      Name: string;
      Path: string;
      Type: string;
      Username: string;
      CredentialTarget: string;
    }[];
  };
const opened = (name: string, count = 5): OpenedFolder => ({
  name,
  kind: "local",
  count,
  at: "2026-11-23T15:00:00.000Z",
});

describe("kindOf", () => {
  it("reads a drive letter as local and a share as network when nothing was picked", () => {
    expect(kindOf({ name: "CT Xcite", path: "E:\\EXCITE-ED" })).toBe("local");
    expect(kindOf({ name: "CT Edge", path: "\\\\server\\CTQA\\CT Edge" })).toBe("network");
  });

  it("lets the hand-picked type win over the path", () => {
    expect(kindOf({ name: "CT Xcite", path: "E:\\EXCITE-ED", kind: "network" })).toBe("network");
    expect(kindOf({ name: "CT Edge", path: "\\\\server\\CTQA\\CT Edge", kind: "local" })).toBe(
      "local",
    );
  });
});

describe("buildSettingsJson", () => {
  it("marks a local folder Local with no login at all", () => {
    const out = parse(
      buildSettingsJson(
        cfg([{ name: "CT Xcite", path: "E:\\EXCITE-ED", user: "HOSPITAL\\qa", kind: "local" }]),
      ),
    );
    expect(out.Sources[0]).toMatchObject({
      Name: "CT Xcite",
      Type: "Local",
      Username: "",
      CredentialTarget: "",
    });
  });

  it("marks a network folder Network and keeps the username plus credential target", () => {
    const out = parse(
      buildSettingsJson(
        cfg([
          {
            name: "CT Edge",
            path: "\\\\server\\CTQA\\CT Edge",
            user: "HOSPITAL\\qa",
            kind: "network",
          },
        ]),
      ),
    );
    expect(out.Sources[0]).toMatchObject({
      Type: "Network",
      Username: "HOSPITAL\\qa",
      CredentialTarget: "CTQA:CT Edge",
    });
  });

  it("exports the schedule and due day as picked", () => {
    const out = JSON.parse(
      buildSettingsJson({ ...DEFAULT, dueDay: 15, days: "weekdays", sync: "60" }),
    ) as {
      MonthlyDueDay: number;
      DailySchedule: string;
      SyncMinutes: string;
    };
    expect(out).toMatchObject({ MonthlyDueDay: 15, DailySchedule: "weekdays", SyncMinutes: "60" });
  });
});

describe("normalizeConfig", () => {
  it("keeps the picked folder type and username through a round trip", () => {
    const back = parseSettingsJson(buildSettingsJson(DEFAULT));
    expect(back.sources.map((s) => s.kind)).toEqual(["network", "network", "network", "local"]);
    expect(back.sources[3]).toMatchObject({ name: "CT Xcite", path: "E:\\EXCITE-ED" });
  });

  it("rejects malformed rows, unknown kinds and schedules atomically", () => {
    for (const raw of [
      "nope",
      { sources: [], dueDay: 99 },
      { sources: [{ path: 5 }], dueDay: 12 },
      { sources: [{ name: "CT Edge", path: "C:/QA", kind: "usb" }], dueDay: 10 },
    ])
      expect(() => normalizeConfig(raw)).toThrow();
  });
});

describe("folder connection status", () => {
  const c = normalizeConfig({
    ...DEFAULT,
    sources: [
      { name: "Xcite", scanner: "xcite", path: "/a/same", kind: "local" },
      { name: "Xcite", scanner: "xcite", path: "/b/same", kind: "local" },
    ],
  });
  const first = c.sources[0]!,
    second = c.sources[1]!;
  const selected: OpenedFolder = {
    ...opened("unrelated leaf", 8),
    sourceId: first.id!,
    bindingRevision: first.bindingRevision!,
  };
  it("requires explicit source/revision association, not names or leaves", () => {
    expect(folderMatches(first, opened("Xcite"))).toBe(false);
    expect(folderMatches(first, selected)).toBe(true);
    expect(folderMatches(second, selected)).toBe(false);
    expect(folderMatches({ ...first, bindingRevision: 2 }, selected)).toBe(false);
  });
  it("keeps opened unrelated folders separate", () => {
    expect(folderRows(c.sources, [selected]).map((r) => Boolean(r.opened))).toEqual([true, false]);
    const loose = opened("same");
    expect(unmatchedFolders(c.sources, [selected, loose])).toEqual([loose]);
  });
});

it("reads a copied Windows settings file and rejects an invalid replacement", () => {
  const original = cfg([
    {
      name: "Main building CT",
      scanner: "edge",
      path: "\\\\server\\QA",
      user: "HOSPITAL\\qa",
      kind: "network",
    },
  ]);
  expect(parseSettingsJson("\uFEFF" + buildSettingsJson(original))).toEqual(original);
  expect(() => parseSettingsJson('{"Sources":[]}')).toThrow("Invalid QA schedule");
  expect(() =>
    parseSettingsJson(buildSettingsJson(cfg([{ name: "", path: "C:/QA", kind: "local" }]))),
  ).toThrow(/Invalid.*scanner/i);
  expect(() =>
    parseSettingsJson(buildSettingsJson(original).replace('"edge"', '"unknown"')),
  ).toThrow(/Invalid.*scanner/i);
});

describe("configured scanners", () => {
  it("maps existing scanner names and folder paths while leaving uncertain legacy entries for the user", () => {
    const sources = [
      { name: "CT Xcite (NEW)", path: "E:\\QA" },
      { name: "CT Flash", path: "\\\\example\\QA" },
      { name: "Main building CT", path: "\\\\example\\QA\\CT Edge\\" },
      { name: "MDP Building (Drive)", path: "\\\\example\\QA" },
      { name: "CT Edge", path: "\\\\example\\QA\\CT Flash" },
      { name: "Shared QA", path: "\\\\example\\QA" },
    ];
    const settings = parseSettingsJson(buildSettingsJson(cfg(sources)));
    expect(settings.sources.map(({ scanner }) => scanner)).toEqual([
      "xcite",
      "flash",
      "edge",
      "drive",
      undefined,
      undefined,
    ]);
  });

  it("groups folders only with the same explicit unit link", () => {
    const c = normalizeConfig({
      ...DEFAULT,
      sources: [
        { name: "New X.cite", path: "C:/QA", scanner: "xcite" },
        { name: "Other X.cite", path: "E:/QA", scanner: "xcite" },
      ],
    });
    expect(configuredScanners(c.sources, c.units)).toHaveLength(2);
    const linked = { ...c.sources[1]!, unitId: c.sources[0]!.unitId! };
    expect(configuredScanners([c.sources[0]!, linked], c.units)).toHaveLength(2);
    expect(
      configuredScanners([c.sources[0]!, linked], c.units).find(
        (row) => row.unitId === c.units[1]!.id,
      )?.folders,
    ).toEqual([]);
    expect(configuredScanners([{ name: "Empty", path: " " }])).toEqual([]);
  });
});

it("persists disabled folders through Settings.json and rejects malformed enabled flags", () => {
  const config = cfg([
    { name: "Synthetic", path: "Z:\\Synthetic", kind: "network", enabled: false },
  ]);
  const restored = parseSettingsJson(buildSettingsJson(config));
  expect(restored.sources[0]).toMatchObject({
    enabled: false,
    kind: "network",
    path: "Z:\\Synthetic",
  });
  expect(() =>
    normalizeConfig({ ...config, sources: [{ ...config.sources[0], enabled: "false" }] }),
  ).toThrow();
});
