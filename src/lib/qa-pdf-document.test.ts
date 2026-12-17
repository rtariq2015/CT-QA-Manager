import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ workers: [] as { destroyed: boolean }[], used: [] as unknown[] }));
vi.mock("./qa-pdf-worker", () => ({ default: "synthetic-worker.mjs" }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  PDFWorker: class {
    destroyed = false;
    constructor() {
      fake.workers.push(this);
    }
    destroy() {
      if (this.destroyed) throw new Error("stopped twice");
      this.destroyed = true;
    }
  },
  getDocument: ({ worker }: { worker: unknown }) => {
    fake.used.push(worker);
    return { destroy: async () => {} };
  },
}));

beforeEach(() => {
  vi.resetModules();
  fake.workers.length = 0;
  fake.used.length = 0;
});
const load = async () => (await import("./qa-pdf-document")).openPdf;
const bytes = () => new Uint8Array([1]);

it("reads one PDF after another with the same worker", async () => {
  const openPdf = await load();
  for (let i = 0; i < 5; i++) await (await openPdf(bytes())).close(false);
  expect(fake.workers).toHaveLength(1);
  expect(fake.workers[0]!.destroyed).toBe(false);
  expect(new Set(fake.used).size).toBe(1);
});
it("gives the next PDF a new worker after a failed read, without stopping one still in use", async () => {
  const openPdf = await load();
  const failing = await openPdf(bytes()),
    other = await openPdf(bytes());
  await failing.close(true);
  expect(fake.workers[0]!.destroyed).toBe(false);
  const next = await openPdf(bytes());
  expect(fake.workers).toHaveLength(2);
  expect(fake.used.at(-1)).toBe(fake.workers[1]);
  await other.close(false);
  expect(fake.workers[0]!.destroyed).toBe(true);
  await next.close(false);
  expect(fake.workers[1]!.destroyed).toBe(false);
});
it("replaces the worker regularly during a long import and stops every replaced one", async () => {
  const openPdf = await load();
  for (let i = 0; i < 501; i++) await (await openPdf(bytes())).close(false);
  expect(fake.workers.map(({ destroyed }) => destroyed)).toEqual([true, true, false]);
});
it("closes a PDF once even when asked twice", async () => {
  const openPdf = await load();
  const pdf = await openPdf(bytes());
  await Promise.all([pdf.close(true), pdf.close(true)]);
  await pdf.close(false);
  expect(fake.workers).toHaveLength(1);
  expect(fake.workers[0]!.destroyed).toBe(true);
});
