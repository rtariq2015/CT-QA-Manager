import { afterEach, expect, it } from "vitest";
import { newSource, newUnit } from "./qa-identity";
import { DEFAULT, normalizeConfig } from "./qa-settings";
import { captureImport, importsReady, pauseImports, resumeImports } from "./qa-import-gate";
afterEach(pauseImports);
it("rejects new and in-flight source imports when enabled changes without a revision change", () => {
  const unit = newUnit("Synthetic", "xcite");
  const source = newSource(unit, "/synthetic/qa");
  const config = normalizeConfig({
    ...DEFAULT,
    schemaVersion: 2,
    units: [unit],
    sources: [source],
    assignments: {},
  });
  const binding = {
    sourceId: source.id!,
    unitId: unit.id,
    bindingRevision: source.bindingRevision!,
  };
  resumeImports(config);
  const gate = captureImport(binding);
  try {
    gate.check();
    // Keep the same registry, epoch and revision to isolate the persisted enabled guard.
    config.sources[0]!.enabled = false;
    expect(importsReady(binding)).toBe(false);
    expect(() => gate.check()).toThrow(/binding changed/);
    expect(() => captureImport(binding)).toThrow(/binding changed/);
    expect(importsReady({ unitId: unit.id })).toBe(true);
    delete config.sources[0]!.enabled;
    expect(importsReady(binding)).toBe(true);
  } finally {
    gate.release();
  }
});
