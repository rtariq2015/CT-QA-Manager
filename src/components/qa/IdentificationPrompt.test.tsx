import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import "pdfjs-dist/legacy/build/pdf.mjs";
import { placedPdf, syntheticPdf } from "@/test/synthetic-pdf";
import { setupDesktop } from "@/test/setup-desktop";
import { QaProvider, useQa } from "@/lib/qa-store";
import { SETTINGS_KEY, normalizeConfig } from "@/lib/qa-settings";
import { newSource, newUnit } from "@/lib/qa-identity";
import type { DesktopBridge } from "@/lib/qa-desktop";
import { pauseImports } from "@/lib/qa-import-gate";
import { AppShell } from "./AppShell";

vi.mock("@/lib/qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  Outlet: () => <p>Any page</p>,
}));
const fixtures: Awaited<ReturnType<typeof setupDesktop>>[] = [];
beforeEach(() => {
  // jsdom has no File.arrayBuffer; the desktop program does.
  Object.defineProperty(File.prototype, "arrayBuffer", {
    configurable: true,
    value: function (this: File) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = reject;
        reader.readAsArrayBuffer(this);
      });
    },
  });
});
afterEach(() => {
  cleanup();
  pauseImports();
  localStorage.clear();
  for (const f of fixtures.splice(0)) f.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(File.prototype, "arrayBuffer");
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
});
const pdf = (serial: string, minute: number) =>
  syntheticPdf([
    "Product Name SOMATOM X.cite",
    `Serial Number: ${serial}`,
    "Summary",
    `Noise (IEC Constancy) 08/01/2025 6:${minute}:02 AM OK`,
    `Homogeneity (IEC Constancy) 08/01/2025 6:${minute}:02 AM OK`,
    "2 Noise (IEC Constancy)",
    "2.1.1 Body",
    "Voltage 100 kV",
    "Kernel Br40d",
    "Result",
    "Slice Results for System A [HU] Status",
    "Tolerance: 6.83 ... 9.25",
    "6 7.5 In Tol.",
  ]);
/** No serial number is saved for Room 1. Room 2's is. */
async function open(room1: Uint8Array[], change: Partial<DesktopBridge> = {}) {
  const f = await setupDesktop((folders) => {
    const a = newUnit("Room 1", "xcite"),
      b = newUnit("Room 2", "xcite");
    return normalizeConfig({
      schemaVersion: 3,
      units: [a, b],
      sources: [newSource(a, folders.original), newSource(b, folders.second)],
      identifierMappings: [
        {
          id: `mapping-${crypto.randomUUID()}`,
          unitId: b.id,
          model: "xcite",
          kind: "serial",
          value: "EXAMPLE-KNOWN",
          status: "active",
          revision: 1,
          provenance: { kind: "legacy-configured" },
        },
      ],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  vi.stubGlobal("URL", { createObjectURL: () => "blob:synthetic", revokeObjectURL: () => {} });
  const [first, second] = f.initial.sources;
  const folders = new Map([
    [first!.id!, room1],
    [second!.id!, [pdf("EXAMPLE-KNOWN", 13)]],
  ]);
  f.bridge.saveCopy = vi.fn(async () => ({ ok: true, existed: false }));
  f.bridge.startFolderScan = vi.fn(async (source) => ({
    ok: true as const,
    id: source.id!,
    total: folders.get(source.id!)!.length,
  }));
  f.bridge.nextFolderBatch = async (id) => ({
    files: folders.get(id)!.map((data, i) => ({
      name: `${i}.pdf`,
      data,
      sourceKey: `synthetic-${id}-${i}`,
      relativePath: `${i}.pdf`,
    })),
    unreadableFiles: [],
    unchanged: 0,
    done: true,
  });
  Object.assign(window, { ctqaDesktop: Object.assign(f.bridge, change) });
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <AppShell />
      <Probe />
    </QaProvider>,
  );
  expect(await screen.findByText("Any page")).toBeInTheDocument();
  return {
    ...f,
    get qa() {
      return qa;
    },
  };
}
/** Room 1's folder holds PDFs from two machines, so the folder alone cannot answer for both. */
async function start() {
  const f = await open([pdf("EXAMPLE-NEW", 11), pdf("EXAMPLE-OTHER", 12)]);
  await screen.findByText("Which scanner is this PDF from?");
  expect(f.bridge.startFolderScan).toHaveBeenCalledTimes(1);
  return f;
}
const click = async (name: string) =>
  act(async () => screen.getByRole<HTMLButtonElement>("button", { name }).click());
const scanners = (qa: ReturnType<typeof useQa>) =>
  qa.reports.map((report) => report.identity?.unitId).sort();

it("files a folder's PDFs under its scanner without asking about a serial number it has not seen", async () => {
  const f = await open([pdf("EXAMPLE-NEW", 11), pdf("EXAMPLE-NEW", 12)]),
    [a, b] = f.initial.units;
  await waitFor(() => expect(f.qa.reports).toHaveLength(3));
  expect(scanners(f.qa)).toEqual([a!.id, a!.id, b!.id].sort());
  expect(screen.queryByText("Which scanner is this PDF from?")).toBeNull();
  expect(f.qa.config).toEqual(f.initial);
});
it("lists a report from another scanner model and keeps reading the folder", async () => {
  const drive = syntheticPdf([
    "Product Name SOMATOM Drive",
    "Report Date 2026-07-01 07:05:14",
    "Quality Daily Noise",
    "Test Results NOT OK",
  ]);
  const f = await open([drive, pdf("EXAMPLE-NEW", 11)]);
  await waitFor(() => expect(f.qa.reports).toHaveLength(2));
  expect(scanners(f.qa)).toEqual(f.initial.units.map((unit) => unit.id).sort());
  expect(f.qa.failedImports).toMatchObject([
    { code: "wrong-scanner", reason: "printed-drive", fileName: "0.pdf", archived: false },
  ]);
  expect(screen.queryByText("Which scanner is this PDF from?")).toBeNull();
});
it("lists another misplaced report that replaces the first one under the same name", async () => {
  const drive = (day: number) =>
    syntheticPdf([
      "Product Name SOMATOM Drive",
      `Report Date 2026-07-0${day} 07:05:14`,
      "Quality Daily Noise",
      "Test Results NOT OK",
    ]);
  const ids = async (data: Uint8Array) => {
    const f = await open([data]);
    await waitFor(() => expect(f.qa.failedImports).toHaveLength(1));
    return f.qa.failedImports[0]!.id.split(",").slice(2).join();
  };
  const first = await ids(drive(1));
  cleanup();
  expect(await ids(drive(2))).not.toBe(first);
});
it("checks the stored unreadable PDFs again once the folders are read", async () => {
  const stored = {
      id: "c".repeat(64),
      fileName: "earlier.pdf",
      at: "2026-07-01T06:00:00Z",
      code: "scanner-unrecognized" as const,
      archived: true,
    },
    settledFailedImports = vi.fn(async (ids: string[]) => ids);
  const f = await open([pdf("EXAMPLE-NEW", 11)], {
    listFailedImports: async () => [stored],
    settledFailedImports,
  });
  await waitFor(() => expect(f.qa.reports).toHaveLength(2));
  await waitFor(() => expect(f.qa.failedImports).toEqual([]));
  expect(settledFailedImports).toHaveBeenCalledWith([stored.id]);
});
it("asks on any page when the automatic scan meets an unknown scanner, and reads on after the answer", async () => {
  const f = await start(),
    [a, b] = f.initial.units;
  await click("Choose scanner");
  await click("Cancel");
  expect(screen.getByText("Which scanner is this PDF from?")).toBeInTheDocument();
  await click("Choose scanner");
  // A PDF in Room 1's folder can only be Room 1's, so no other scanner is offered.
  const choice = screen.getByLabelText<HTMLSelectElement>("Scanner for this PDF");
  expect(choice).toHaveValue(a!.id);
  expect([...choice.options].map((option) => option.value)).toEqual(["", a!.id]);
  expect(screen.queryByRole("button", { name: "Add as a new scanner" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  await click("Use scanner for this report");
  await waitFor(() => expect(f.qa.reports).toHaveLength(3));
  expect(scanners(f.qa)).toEqual([a!.id, a!.id, b!.id].sort());
  expect(screen.queryByText("Which scanner is this PDF from?")).toBeNull();
});
it("'Not now' puts that scanner off without holding up the other folders", async () => {
  const f = await start();
  await click("Not now");
  await waitFor(() => expect(f.qa.reports).toHaveLength(2));
  expect(scanners(f.qa)).toEqual(f.initial.units.map((unit) => unit.id).sort());
  expect(screen.queryByText("Which scanner is this PDF from?")).toBeNull();
  expect(f.qa.config).toEqual(f.initial);
});
it("'Not now' covers a report of another length from the same scanner", async () => {
  const long = (pages: number, minute: number) =>
    placedPdf(
      Array.from({ length: pages }, () =>
        [
          "Example Imaging Center | SOMATOM X.cite | Serial Number: EXAMPLE-OTHER",
          "Summary",
          `Noise (IEC Constancy) 08/01/2025 6:${minute}:02 AM OK`,
          "Text",
          "Text",
          "Text",
          "Text",
        ].map((text, i) => ({ x: 60, y: 750 - i * 20, text })),
      ),
    );
  const f = await open([pdf("EXAMPLE-NEW", 11), long(1, 14), long(2, 15)]);
  await screen.findByText("Which scanner is this PDF from?");
  await click("Not now");
  await waitFor(() => expect(f.qa.reports).toHaveLength(2));
  expect(screen.queryByText("Which scanner is this PDF from?")).toBeNull();
});
