import { act, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { recordFolderCheck } from "@/lib/qa-logger";
import { DEFAULT, SETTINGS_KEY, normalizeConfig } from "@/lib/qa-settings";
import { QaProvider } from "@/lib/qa-store";
import { newUnit, newSource } from "@/lib/qa-identity";
import { ScannerLights } from "./FolderStatus";

it("shows a failed intake folder even when another folder for the scanner is reachable", async () => {
  const unit = newUnit("Main scanner", "edge");
  const first = newSource(unit, "C:/QA"),
    second = { ...newSource(unit, "E:/QA"), name: "Alternate intake" };
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify(
      normalizeConfig({
        ...DEFAULT,
        schemaVersion: 2,
        units: [unit],
        assignments: {},
        sources: [first, second],
      }),
    ),
  );
  recordFolderCheck(first, true);

  render(
    <QaProvider>
      <ScannerLights />
    </QaProvider>,
  );
  expect(await screen.findByText("Main scanner")).toBeInTheDocument();
  expect(screen.queryByText("Alternate intake")).not.toBeInTheDocument();
  expect(await screen.findByRole("img", { name: "Folder checks pending" })).toBeInTheDocument();

  act(() => recordFolderCheck(second, false));
  expect(screen.getByRole("img", { name: "A folder check failed" })).toBeInTheDocument();

  act(() => recordFolderCheck(second, true));
  expect(screen.getByRole("img", { name: "All folder checks succeeded" })).toBeInTheDocument();
});
