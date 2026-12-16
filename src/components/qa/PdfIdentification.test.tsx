import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as fs from "node:fs";
import * as path from "node:path";
import "pdfjs-dist/legacy/build/pdf.mjs";
import { syntheticPdf } from "@/test/synthetic-pdf";
import { setupDesktop } from "@/test/setup-desktop";
import { QaProvider, useQa } from "@/lib/qa-store";
import { SETTINGS_KEY, normalizeConfig, parseSettingsJson } from "@/lib/qa-settings";
import { newUnit, newSource } from "@/lib/qa-identity";
import { parseSiemensPages } from "@/lib/qa-parser";
import { waitForImports, pauseImports } from "@/lib/qa-import-gate";
import { usePdfIdentification, pendingIdentification } from "./usePdfIdentification";
import { useFolderReader } from "./useFolderReader";
import type { PdfImportResult } from "@/lib/qa-pdf";
// These named cases require positive directory-sync setup durability, unavailable on Windows.
const posixSetup = it.skipIf(process.platform === "win32");

vi.mock("@/lib/qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
const fixtures: Awaited<ReturnType<typeof setupDesktop>>[] = [];
afterEach(() => {
  cleanup();
  pauseImports();
  localStorage.clear();
  for (const f of fixtures.splice(0)) f.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
function file(serial: string, time = "6:17:02") {
  const lines = [
    "Product Name SOMATOM X.cite",
    `Serial Number: ${serial}`,
    "Summary",
    `Noise (IEC Constancy) 08/01/2025 ${time} AM NOT OK`,
    "Homogeneity (IEC Constancy) 08/01/2025 6:16:19 AM OK",
    "2 Noise (IEC Constancy)",
    "2.1.1 Body",
    "Voltage 100 kV",
    "Kernel Br40d",
    "Result",
    "Slice Results for System A [HU] Status",
    "Tolerance: 6.83 ... 9.25",
    "6 10.21 Out Tol.",
  ];
  const bytes = syntheticPdf(lines);
  const f = new File([bytes], "same.pdf", { type: "application/pdf" });
  Object.defineProperty(f, "arrayBuffer", { value: async () => bytes.slice().buffer });
  return { f, bytes, lines };
}
async function start(native = false, empty = false, strict = false, protectedHistory = false) {
  const f = await setupDesktop((folders) => {
    const a = newUnit("Same Xcite", "xcite"),
      b = newUnit("Same Xcite", "xcite");
    return normalizeConfig({
      schemaVersion: 3,
      units: empty
        ? []
        : [
            a,
            b,
            ...(protectedHistory ? [{ ...newUnit("Retired Xcite", "xcite"), retired: true }] : []),
          ],
      sources: empty ? [] : [newSource(a, folders.original), newSource(b, folders.second)],
      identifierMappings: protectedHistory
        ? [
            {
              id: `mapping-${crypto.randomUUID()}`,
              unitId: a.id,
              model: "xcite",
              kind: "serial",
              value: "000-OLD",
              status: "retired",
              revision: 7,
              provenance: { kind: "legacy-configured" },
            },
          ]
        : [],
      assignments: protectedHistory
        ? { r42: { unitId: a.id, model: "xcite", basis: "operator" } }
        : {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  if (protectedHistory) localStorage.setItem("qa-filings", '{"r42":"Monthly","__proto__":"Other"}');
  if (native) Object.assign(window, { ctqaDesktop: f.bridge });
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:prepared-success"),
    revokeObjectURL: vi.fn(),
  });
  let qa!: ReturnType<typeof useQa>,
    reader!: ReturnType<typeof usePdfIdentification>,
    folder!: ReturnType<typeof useFolderReader>;
  function Probe() {
    qa = useQa();
    reader = usePdfIdentification();
    folder = useFolderReader();
    return (
      <>
        {reader.identification}
        {folder.inputEl}
      </>
    );
  }
  render(
    strict ? (
      <StrictMode>
        <QaProvider>
          <Probe />
        </QaProvider>
      </StrictMode>
    ) : (
      <QaProvider>
        <Probe />
      </QaProvider>
    ),
  );
  await waitFor(() => {
    expect(qa.settingsReady).toBe(true);
    expect(qa.catalogReadyForScan).toBe(true);
  });
  if (protectedHistory) {
    // A genuine legacy report can lack a unit identifier. Keep its permanent ID,
    // printed QA/readings and existing filing while supplying the evidence that
    // strict future-mapping validation requires for every prior assignment.
    const legacy = {
      ...parseSiemensPages(
        [
          {
            page: 1,
            lines: file("000-LEGACY").lines.filter((line) => !line.startsWith("Serial Number:")),
          },
        ],
        "legacy.pdf",
        1,
      ),
      id: "r42",
    };
    await act(async () => {
      qa.addReport(legacy);
    });
    await waitFor(() => expect(qa.reports.some((report) => report.id === "r42")).toBe(true));
  }
  return {
    ...f,
    get qa() {
      return qa;
    },
    get reader() {
      return reader;
    },
    get folder() {
      return folder;
    },
  };
}
async function pending(f: Awaited<ReturnType<typeof start>>, pdf: File) {
  let result!: Promise<PdfImportResult | null | typeof pendingIdentification>;
  act(() => {
    result = f.reader.read(pdf);
  });
  await screen.findByRole("dialog");
  await waitForImports(100);
  return { result };
}
it("report-only keeps future mappings untouched; cancel/unmount retain no reports/units/URLs", async () => {
  const f = await start(),
    input = file("000-NEW"),
    before = localStorage.getItem(SETTINGS_KEY),
    unit = f.initial.units[0]!;
  const p = await pending(f, input.f);
  expect(screen.getByText(/Serial number: 000-NEW/)).toHaveTextContent(/page 1/);
  expect(screen.getByText(/generated from model/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Physical scanner"), { target: { value: unit.id } });
  await act(async () => {
    screen.getByRole<HTMLButtonElement>("button", { name: "Use scanner for this report" }).click();
    await p.result;
  });
  expect(f.qa.config.identifierMappings).toEqual([]);
  expect(f.qa.reports).toHaveLength(1);
  expect(f.qa.reports[0]?.printedStatus).toBe("NOT OK");
  expect(f.qa.reports[0]?.needsReview).toBe(true);
  expect(f.qa.config.assignments[f.qa.reports[0]!.id]?.unitId).toBe(unit.id);
  const second = await pending(f, file("000-NEW", "6:18:02").f);
  fireEvent.click(screen.getByRole("button", { name: "Cancel identification" }));
  await second.result;
  expect(f.qa.reports).toHaveLength(1);
  expect(f.qa.config.units).toHaveLength(2);
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(SETTINGS_KEY)).not.toBe(before);
  const third = await pending(f, file("000-OTHER").f);
  cleanup();
  await third.result;
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
});
it("explicit remember maps only chosen exact ID; next PDF imports automatically without dialog", async () => {
  const f = await start(),
    p = await pending(f, file("000-X").f),
    unit = f.initial.units[1]!;
  fireEvent.change(screen.getByLabelText("Physical scanner"), { target: { value: unit.id } });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Remember this printed identifier for future reports" }),
  );
  await act(async () => {
    screen.getByRole<HTMLButtonElement>("button", { name: "Use scanner for this report" }).click();
    await p.result;
  });
  expect(f.qa.config.identifierMappings).toHaveLength(1);
  expect(f.qa.config.identifierMappings[0]).toMatchObject({
    unitId: unit.id,
    value: "000-X",
    provenance: { kind: "printed-confirmed", page: 1 },
  });
  let result: unknown;
  await act(async () => {
    result = await f.reader.read(file("000-X", "6:19:02").f);
  });
  expect(result).not.toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.qa.reports).toHaveLength(2);
  expect(new Set(f.qa.reports.map((r) => r.id)).size).toBe(2);
  expect(
    f.qa.reports.every((r) => r.identity?.unitId === unit.id && r.printedStatus === "NOT OK"),
  ).toBe(true);
});
posixSetup(
  "new native scanner uses accepted exact preview/setup transaction with no import deadlock; saved mapping survives archive failure",
  async () => {
    const f = await start(true, true),
      p = await pending(f, file("001-NATIVE").f);
    fireEvent.click(screen.getByRole("button", { name: "Create scanner in draft" }));
    expect(screen.getByLabelText("Location (user metadata, optional)")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Scanner name (user metadata)"), {
      target: { value: "Bay Ridge" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Remember this printed identifier for future reports" }),
    );
    await act(async () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Preview scanner folders" }).click(),
    );
    await screen.findByRole("region", { name: "Exact scanner folder preview" });
    const request = vi.mocked(f.bridge.previewSetup!).mock.calls[0]![0];
    expect(request.choices).toEqual([]);
    expect(fs.existsSync(f.library)).toBe(false);
    await act(async () => {
      screen
        .getByRole<HTMLButtonElement>("button", { name: "Use scanner for this report" })
        .click();
      await p.result;
    });
    const result = await p.result;
    if (result === null || result === pendingIdentification)
      throw Error("Synthetic native import did not finish");
    expect(result.archiveError).toMatch(/does not run imports/);
    expect(f.bridge.beginSetup).toHaveBeenCalledTimes(1);
    expect(f.qa.config.units).toHaveLength(1);
    expect(f.qa.config.identifierMappings).toHaveLength(1);
    expect(f.qa.config.units[0]?.archiveRoot).toMatch(/^Bay-Ridge--/);
    expect(fs.readdirSync(path.join(f.library, f.qa.config.units[0]!.archiveRoot))).toEqual([]);
    expect(f.native.read()).toBe(request.target);
    expect(f.qa.reports[0]?.needsReview).toBe(true);
    expect(localStorage.getItem("qa-filings")).toBeNull();
  },
);
it("native scan stops and closes lease before pending identity; no old batch continuation or hidden dialog", async () => {
  const f = await start(true),
    input = file("UNKNOWN-FOLDER");
  let fresh = false;
  const end = vi.fn(async () => {}),
    next = vi.fn(async (id: string) => ({
      files:
        id === "other-lease"
          ? []
          : [
              {
                name: "same.pdf",
                data: input.bytes,
                sourceKey: "synthetic-fingerprint",
                relativePath: "sub/same.pdf",
              },
            ],
      unreadableFiles: [],
      unchanged: 0,
      done: fresh,
    }));
  // Native File transport is real; provide browser File.arrayBuffer in jsdom only.
  const old = Object.getOwnPropertyDescriptor(File.prototype, "arrayBuffer");
  Object.defineProperty(File.prototype, "arrayBuffer", {
    configurable: true,
    value: function (this: File) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as ArrayBuffer);
        r.onerror = reject;
        r.readAsArrayBuffer(this);
      });
    },
  });
  f.bridge.startFolderScan = vi.fn(async (source) => ({
    ok: true as const,
    id: source.id === f.initial.sources[0]!.id ? "native-lease" : "other-lease",
    total: source.id === f.initial.sources[0]!.id ? 2 : 0,
  }));
  f.bridge.nextFolderBatch = next;
  f.bridge.endFolderScan = end;
  try {
    await act(async () => f.folder.connectAll());
    expect(end).toHaveBeenCalledExactlyOnceWith("native-lease");
    expect(next).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Identify pending PDF" })).toBeInTheDocument();
    expect(f.qa.reports).toHaveLength(0);
    expect(f.bridge.beginSetup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Identify pending PDF" }));
    fireEvent.change(screen.getByLabelText("Physical scanner"), {
      target: { value: f.initial.units[0]!.id },
    });
    await act(async () =>
      screen
        .getByRole<HTMLButtonElement>("button", { name: "Use scanner for this report" })
        .click(),
    );
    await screen.findByText(/No PDF was imported from the previous scan/);
    expect(f.qa.reports).toHaveLength(0);
    expect(f.qa.config.identifierMappings).toEqual([]);
    expect(Object.keys(f.qa.config.assignments)).toHaveLength(1);
    expect(next).toHaveBeenCalledTimes(1); // never consume another batch from the ended lease
    fresh = true;
    await act(async () => f.folder.connectAll());
    expect(next).toHaveBeenCalledTimes(3); // fresh enumeration of both configured sources
    expect(f.qa.reports).toHaveLength(1);
    expect(f.qa.reports[0]?.id).toBe(Object.keys(f.qa.config.assignments)[0]);
    expect(f.qa.reports[0]?.printedStatus).toBe("NOT OK");
    expect(f.qa.reports[0]?.needsReview).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    if (old) Object.defineProperty(File.prototype, "arrayBuffer", old);
    else Reflect.deleteProperty(File.prototype, "arrayBuffer");
  }
});

it("StrictMode and failed durable settings write retain the pending PDF/draft without a false import", async () => {
  const f = await start(false, false, true),
    p = await pending(f, file("FAIL-PERSIST").f);
  const before = localStorage.getItem(SETTINGS_KEY),
    unit = f.initial.units[0]!;
  fireEvent.change(screen.getByLabelText("Physical scanner"), { target: { value: unit.id } });
  const original = Storage.prototype.setItem;
  let failures = 0;
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key === SETTINGS_KEY && failures++ === 0) throw Error("Synthetic settings denied");
    original.call(this, key, value);
  });
  try {
    await act(async () =>
      screen
        .getByRole<HTMLButtonElement>("button", { name: "Use scanner for this report" })
        .click(),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Use scanner for this report" })).toBeEnabled(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/Synthetic settings denied/);
    expect(screen.getByLabelText("Physical scanner")).toHaveValue(unit.id);
    expect(f.qa.reports).toHaveLength(0);
    expect(f.qa.config.assignments).toEqual({});
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(before);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel identification" }));
    expect(await p.result).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

const physicalChoice = () => screen.getByLabelText<HTMLSelectElement>("Physical scanner");
function choosePhysical(id: string) {
  fireEvent.change(physicalChoice(), { target: { value: id } });
}
async function nativeDraftPreview(f: Awaited<ReturnType<typeof start>>) {
  f.queue.push(f.folders.extra);
  await act(async () =>
    screen
      .getByRole<HTMLButtonElement>("button", { name: "Choose existing intake folder" })
      .click(),
  );
  await act(async () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Preview scanner folders" }).click(),
  );
  await screen.findByRole("region", { name: "Exact scanner folder preview" });
  const selection = await vi.mocked(f.bridge.pickSetupFolder!).mock.results.at(-1)!.value;
  const plan = await vi.mocked(f.bridge.previewSetup!).mock.results.at(-1)!.value;
  const target = parseSettingsJson(vi.mocked(f.bridge.previewSetup!).mock.calls.at(-1)![0].target);
  return { selection: selection!, plan, target };
}
for (const native of [false, true]) {
  it.skipIf(process.platform === "win32" && native)(
    `create then existing in native=${native} discards only abandoned additions/grants and saves exact intended report decision`,
    async () => {
      const f = await start(native, false, false, true),
        input = file("001-SWITCH"),
        p = await pending(f, input.f);
      const oldUnits = structuredClone(f.qa.config.units),
        oldSources = structuredClone(f.qa.config.sources),
        oldMappings = structuredClone(f.qa.config.identifierMappings),
        oldAssignment = structuredClone(f.qa.config.assignments["r42"]),
        oldReport = structuredClone(f.qa.reports.find((report) => report.id === "r42"));
      const sentinel = fs.readFileSync(path.join(f.folders.extra, "sentinel.txt"));
      fireEvent.click(screen.getByRole("button", { name: "Create scanner in draft" }));
      const abandoned = physicalChoice().value;
      expect(oldUnits.some((u) => u.id === abandoned)).toBe(false);
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Remember this printed identifier for future reports",
        }),
      );
      const prior = native ? await nativeDraftPreview(f) : undefined;
      if (prior) {
        expect(prior.target.units.some((u) => u.id === abandoned)).toBe(true);
        expect(prior.target.sources.some((source) => source.unitId === abandoned)).toBe(true);
        expect(prior.target.identifierMappings.some((m) => m.unitId === abandoned)).toBe(true);
      }
      choosePhysical(oldUnits[0]!.id);
      expect([...physicalChoice().options].map((option) => option.value)).not.toContain(abandoned);
      expect(screen.queryByRole("region", { name: "Exact scanner folder preview" })).toBeNull();
      if (prior) {
        expect(f.bridge.cancelSetup).toHaveBeenCalledWith(prior.selection.token);
        expect(f.bridge.cancelSetup).toHaveBeenCalledWith(prior.plan.token);
      }
      // This confirmation is report-only. The earlier opt-in for the abandoned unit
      // must not leave a mapping behind, and committed history remains immutable.
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Remember this printed identifier for future reports",
        }),
      );
      await act(async () => {
        screen
          .getByRole<HTMLButtonElement>("button", { name: "Use scanner for this report" })
          .click();
        await p.result;
      });
      expect(f.qa.config.units).toEqual(oldUnits);
      expect(f.qa.config.sources).toEqual(oldSources);
      expect(f.qa.config.identifierMappings).toEqual(oldMappings);
      expect(f.qa.config.assignments["r42"]).toEqual(oldAssignment);
      expect(Object.values(f.qa.config.assignments).some((a) => a.unitId === abandoned)).toBe(
        false,
      );
      const report = f.qa.reports.find((report) => report.id !== "r42");
      if (!report) throw Error("Synthetic confirmed report missing");
      expect(f.qa.reports).toHaveLength(2);
      expect(f.qa.reports.find((report) => report.id === "r42")).toEqual(oldReport);
      expect(f.qa.config.assignments[report.id]?.unitId).toBe(oldUnits[0]!.id);
      expect(report.printedStatus).toBe("NOT OK");
      expect(report.needsReview).toBe(true);
      expect(report.measurements).toHaveLength(1);
      expect(report.measurements[0]).toMatchObject({
        value: 10.21,
        lower: 6.83,
        upper: 9.25,
        kv: 100,
        mode: "Body",
        kernel: "Br40d",
      });
      expect(localStorage.getItem("qa-filings")).toBe('{"r42":"Monthly","__proto__":"Other"}');
      expect(Buffer.from(await input.f.arrayBuffer()).equals(Buffer.from(input.bytes))).toBe(true);
      expect(fs.readFileSync(path.join(f.folders.extra, "sentinel.txt"))).toEqual(sentinel);
      expect(fs.existsSync(f.library)).toBe(false);
      expect(fs.existsSync(f.journal)).toBe(false);
      expect(f.bridge.beginSetup).not.toHaveBeenCalled();
      expect(f.bridge.commitSetup).not.toHaveBeenCalled();
      expect(f.bridge.saveLogin).not.toHaveBeenCalled();
      expect(f.bridge.approveLegacyLogin).not.toHaveBeenCalled();
    },
  );
}
for (const native of [false, true]) {
  it.skipIf(process.platform === "win32" && native)(
    `repeated create/existing switches and cancellation in native=${native} never duplicate or lose committed records`,
    async () => {
      const f = await start(native, false, false, true),
        before = localStorage.getItem(SETTINGS_KEY),
        nativeBefore = f.native.read(),
        p = await pending(f, file("001-CANCEL-SWITCH").f);
      fireEvent.click(screen.getByRole("button", { name: "Create scanner in draft" }));
      const abandoned = physicalChoice().value;
      choosePhysical(f.initial.units[0]!.id);
      choosePhysical(f.initial.units[1]!.id);
      choosePhysical(f.initial.units[0]!.id);
      expect(physicalChoice()).toHaveValue(f.initial.units[0]!.id);
      expect([...physicalChoice().options].map((option) => option.value)).not.toContain(abandoned);
      fireEvent.click(screen.getByRole("button", { name: "Create scanner in draft" }));
      const newDraft = physicalChoice().value;
      expect(newDraft).not.toBe(abandoned); // an explicit new Create, not a cached abandoned grant
      expect(
        [...physicalChoice().options].filter(
          (option) => option.value && !f.initial.units.some((u) => u.id === option.value),
        ),
      ).toHaveLength(1);
      const prior = native ? await nativeDraftPreview(f) : undefined;
      fireEvent.click(screen.getByRole("button", { name: "Cancel identification" }));
      expect(await p.result).toBeNull();
      expect(f.qa.config).toEqual(f.initial);
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(before);
      expect(f.native.read()).toBe(nativeBefore);
      expect(f.qa.reports).toHaveLength(1);
      expect(f.qa.reports[0]?.id).toBe("r42");
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(f.bridge.beginSetup).not.toHaveBeenCalled();
      if (prior) {
        expect(f.bridge.cancelSetup).toHaveBeenCalledWith(prior.plan.token);
        expect(f.bridge.cancelSetup).toHaveBeenCalledWith(prior.selection.token);
      }
      expect(fs.existsSync(f.library)).toBe(false);
      expect(fs.existsSync(f.journal)).toBe(false);
    },
  );
}
it("external settings refresh conflicts before abandoned-draft cleanup and never overwrites committed changes", async () => {
  const f = await start(),
    p = await pending(f, file("001-CONFLICT").f);
  fireEvent.click(screen.getByRole("button", { name: "Create scanner in draft" }));
  const pendingId = physicalChoice().value;
  await act(async () => {
    await f.qa.saveConfig({ ...f.qa.config, dueDay: 22 });
  });
  choosePhysical(f.initial.units[0]!.id);
  expect(screen.getByRole("alert")).toHaveTextContent(/Settings changed elsewhere/);
  expect(physicalChoice()).toHaveValue(pendingId);
  expect(screen.getByRole("button", { name: "Use scanner for this report" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel identification" }));
  await p.result;
  expect(f.qa.config.dueDay).toBe(22);
  expect(f.qa.config.units).toEqual(f.initial.units);
  expect(f.qa.reports).toHaveLength(0);
});
