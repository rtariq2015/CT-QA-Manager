import { expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import "pdfjs-dist/legacy/build/pdf.mjs";
import { syntheticPdf } from "@/test/synthetic-pdf";
import { nativeCaptureHarness } from "@/test/native-capture-harness";
import { previewFolderModel } from "./qa-folder-model";
vi.mock("./qa-pdf-worker", () => ({
  default: pathToFileURL(
    createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  ).href,
}));
const pdf = (model: string) =>
  syntheticPdf([
    "Product Name SOMATOM " + model,
    "Serial Number: SYNTHETIC",
    "2026-01-01 10:00:00",
    "Quality IEC Constancy Table Position",
    "Test Results NOT OK",
  ]);
it("checks every batch of native picker PDFs, never filenames, and expires the selection", async () => {
  const h = nativeCaptureHarness();
  try {
    const folder = join(h.root, "Flash");
    mkdirSync(folder);
    Object.assign(h.dialog, { showOpenDialog: async () => ({ filePaths: [folder] }) });
    for (let i = 0; i < 9; i++) writeFileSync(join(folder, i + ".pdf"), pdf("Drive"));
    const { pickPreview, nextPreview, endPreview } = h.bridge;
    await expect(nextPreview!(folder)).rejects.toThrow();
    const first = await pickPreview!();
    expect(first?.path).toBe(folder);
    const progress = vi.fn();
    const result = await previewFolderModel(
      nextPreview!,
      first!.id,
      new AbortController().signal,
      progress,
    );
    expect(result).toEqual({ model: "drive" });
    expect(progress).toHaveBeenCalledTimes(9);
    await expect(nextPreview!(first!.id)).rejects.toThrow();
    const second = await pickPreview!();
    await endPreview!(second!.id);
    await expect(nextPreview!(second!.id)).rejects.toThrow();
    const third = await pickPreview!();
    h.revoke();
    await expect(nextPreview!(third!.id)).rejects.toThrow();
  } finally {
    h.cleanup();
  }
});
it("leaves mixed, unknown, empty and unreadable selections unassigned", async () => {
  for (const [index, files] of [
    [pdf("Drive"), pdf("Definition Flash")],
    [pdf("Drive"), syntheticPdf()],
    [],
    [new Uint8Array()],
  ].entries()) {
    const result = await previewFolderModel(
      async () => ({ files, total: files.length, done: true }),
      "token",
      new AbortController().signal,
      vi.fn(),
    );
    expect(result.model).toBeUndefined();
    expect(result.error).toBeTruthy();
    if (index === 0) expect(result.error).toContain("different scanner models");
  }
});
