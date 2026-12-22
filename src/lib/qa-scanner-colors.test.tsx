import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { newUnit, reconcileConfig } from "./qa-identity";
import {
  DEFAULT,
  normalizeConfig,
  buildSettingsJson,
  parseSettingsJson,
  portableConfig,
} from "./qa-settings";
import { scannerColors, withScannerColors, swatches } from "./qa-scanner-colors";
import { ScannerColorPicker } from "@/components/qa/settings/ScannerColorPicker";
const units = [newUnit("Old", "xcite"), newUnit("New", "xcite")];
const config = normalizeConfig({
  ...DEFAULT,
  schemaVersion: 3,
  units,
  assignments: {},
  identifierMappings: [],
  sources: [],
});
afterEach(cleanup);
it("assigns separate colors on older settings and preserves custom colors across saves, rename and USB moves", () => {
  const assigned = withScannerColors(config.units);
  expect(assigned.map((u) => u.color)).toEqual([swatches.Blue, swatches.Orange]);
  const next = reconcileConfig(
    config,
    { ...config, units: [{ ...assigned[0]!, color: "#2468ac" }, assigned[1]!] },
    [],
  );
  const saved = parseSettingsJson(buildSettingsJson(portableConfig(next)));
  const changed = withScannerColors([
    { ...saved.units[1]!, name: "Renamed" },
    { ...saved.units[0]!, retired: true },
    newUnit("Third", "xcite"),
  ]);
  expect(changed[0]!.color).toBe(swatches.Orange);
  expect(changed[1]!.color).toBe("#2468ac");
  expect(new Set(changed.map((u) => u.color)).size).toBe(3);
});
it("allocates unique colors past the named palette and keeps the first model defaults", () => {
  const more = Array.from({ length: 30 }, (_, i) => newUnit("Room " + i, "flash"));
  const colors = scannerColors([...more, ...units]);
  expect(new Set(colors.values()).size).toBe(32);
  expect(colors.get(units[0]!.id)).toBe(swatches.Blue);
});
it("rejects malformed and repeated colors on import", () => {
  for (const color of ["url(foo)", "#123ABC", 123]) {
    expect(() =>
      normalizeConfig({
        ...config,
        units: [
          { ...units[0]!, color: "#123abc" },
          { ...units[1]!, color },
        ],
      }),
    ).toThrow(/color/);
  }
});
it("shows which colors are taken and prevents assigning one twice", () => {
  const onChoose = vi.fn();
  render(<ScannerColorPicker units={units} unit={units[0]!} onChoose={onChoose} />);
  fireEvent.click(screen.getByRole("button", { name: /Orange/ }));
  fireEvent.change(screen.getByLabelText("Custom color"), { target: { value: swatches.Orange } });
  expect(screen.getByRole("alert").textContent).toContain("New");
  expect(onChoose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Gold" }));
  expect(onChoose).toHaveBeenCalledWith(swatches.Gold);
});
