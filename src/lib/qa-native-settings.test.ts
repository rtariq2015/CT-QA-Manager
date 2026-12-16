import { expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromSettingsJson } from "../../electron/unit-schema.mjs";
import { buildSettingsJson, normalizeConfig } from "./qa-settings";
const require = createRequire(import.meta.url);
const { createSettingsStore } = require("../../electron/settings-store.cjs");
it("native settings compare-and-swap preserves exact preimages and rejects stale/invalid whole writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ctqa02-settings-")),
    file = join(dir, "Settings.json");
  try {
    const store = createSettingsStore(
      () => file,
      async (text: string) => fromSettingsJson(text),
    );
    const one = buildSettingsJson(
      normalizeConfig({ sources: [], dueDay: 10, days: "every", sync: "launch" }),
    );
    await store.write(one, null);
    expect(readFileSync(file, "utf8")).toBe(one);
    await expect(store.write('{"Sources":[null]}', one)).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe(one);
    await expect(store.write(one, null)).rejects.toThrow(/changed/);
    expect(readFileSync(file, "utf8")).toBe(one);
    await store.write(null, one);
    expect(existsSync(file)).toBe(false);
    const preimages = readdirSync(dir).filter((n) => n.startsWith("Settings.preimage."));
    expect(preimages).toHaveLength(2);
    expect(
      preimages
        .map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")))
        .some((p) => p.exists && p.text === one),
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
