import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
type MockRoute = { component: ComponentType };
const state = vi.hoisted(() => ({
  build: vi.fn(),
  prepare: vi.fn(),
  write: vi.fn(),
  picker: vi.fn(),
  reports: vi.fn(),
  csv: vi.fn(),
  html: vi.fn(),
  download: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  setBusy: vi.fn(),
  log: vi.fn(),
  usb: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: MockRoute) => ({
    ...options,
    useSearch: () => ({}),
    useNavigate: () => vi.fn(),
  }),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/lib/qa-store", () => {
  const qa = {
    reports: [
      {
        id: "synthetic",
        scanner: "xcite",
        date: "2026-12-15",
        time: "07:00",
        fileName: "synthetic.pdf",
        type: "Daily",
        suggested: "Daily",
        originalUrl: "blob:synthetic",
        source: "uploaded",
        measurements: [],
        printedStatus: "NOT OK",
      },
    ],
    config: {
      schemaVersion: 2,
      units: [],
      sources: [],
      assignments: {},
      days: "every",
      dueDay: 10,
      sync: "launch",
    },
    settingsReady: true,
    overrides: {},
    pending: [],
    failedImports: [],
    theme: "light",
    compact: false,
  };
  return { useQa: () => ({ ...qa, reports: state.reports(qa.reports) ?? qa.reports }) };
});
vi.mock("@/components/qa/LiveLog", () => ({
  useConnection: () => ({ state: "idle" }),
  LiveLogView: () => null,
}));
vi.mock("@/components/qa/FolderExplorer", () => ({ FolderExplorer: () => null }));
vi.mock("@/components/qa/useFolderReader", () => ({
  picker: state.picker,
  useFolderReader: () => ({
    busy: null,
    setBusy: state.setBusy,
    openFolder: vi.fn(),
    inputEl: null,
  }),
}));
vi.mock("@/lib/qa-library", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/qa-library")>()),
  buildZip: state.build,
  buildExportFiles: state.prepare,
  writeExportDirectory: state.write,
  buildCsv: state.csv,
  buildSummaryHtml: state.html,
  download: state.download,
}));
vi.mock("@/lib/qa-portable", () => ({ buildUsbPackage: state.usb }));
vi.mock("@/lib/qa-logger", () => ({ log: state.log }));
vi.mock("sonner", () => ({
  toast: { success: state.success, warning: state.warning, error: state.error },
}));
import { Route as ExportsRoute } from "@/routes/exports";
import { Route as FoldersRoute } from "@/routes/folders";
import { Route as SettingsRoute } from "@/routes/settings";
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it.each(["reject", "partial", "complete", "download-throw"])(
  "exports caller handles %s truthfully and releases busy state",
  async (outcome) => {
    if (outcome === "reject") state.build.mockRejectedValue(Error("SYNTHETIC packaging failure"));
    else
      state.build.mockResolvedValue({
        zip: new Uint8Array([1]),
        pdfs: outcome === "partial" ? 0 : 1,
        omitted: outcome === "partial" ? 1 : 0,
      });
    if (outcome === "download-throw")
      state.download.mockImplementation(() => {
        throw Error("SYNTHETIC request denied");
      });
    const Component = (ExportsRoute as unknown as MockRoute).component;
    render(<Component />);
    const more = screen.getByText(/Other downloads/);
    expect(more.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "Download inspection ZIP" })).toBeVisible();
    fireEvent.click(more);
    expect(screen.getByText("Printed NOT OK · 1")).toBeVisible();
    expect(screen.getByText("Daily · 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Download ZIP" })).toBeEnabled());
    if (outcome === "reject" || outcome === "download-throw") {
      expect(state.error).toHaveBeenCalled();
      expect(state.success).not.toHaveBeenCalled();
      expect(state.warning).not.toHaveBeenCalled();
    } else if (outcome === "partial") {
      expect(screen.getByText(/Last ZIP request/)).toHaveTextContent("1 omitted");
      expect(state.log).toHaveBeenCalledWith(
        "warning",
        "app",
        expect.stringContaining("1 omitted"),
      );
      expect(state.warning).toHaveBeenCalledWith(
        expect.stringContaining("0 verified PDFs included; 1 omitted"),
      );
      expect(state.success).not.toHaveBeenCalled();
    } else
      expect(state.success).toHaveBeenCalledWith(
        expect.stringContaining("delivery is not confirmed"),
      );
  },
);
it.each(["ZIP", "directory"])("Folders limits %s copies to the displayed source", async (mode) => {
  state.reports.mockImplementation(([original]) => [
    original,
    { ...original, id: "other", source: undefined },
  ]);
  const output = { pdfs: 1, omitted: 0, files: {}, zip: new Uint8Array([1]) };
  state.build.mockResolvedValue(output);
  state.prepare.mockResolvedValue(output);
  if (mode === "directory") state.picker.mockReturnValue(async () => ({}));
  const Component = (FoldersRoute as unknown as MockRoute).component;
  render(<Component />);
  fireEvent.click(screen.getByRole("button", { name: "Imported PDFs" }));
  fireEvent.click(screen.getByText("Save a copy or export reports"));
  fireEvent.click(screen.getByRole("button", { name: /Save organized copy/ }));
  await waitFor(() => expect(state.success).toHaveBeenCalled());
  const pack = mode === "directory" ? state.prepare : state.build;
  expect(pack.mock.calls[0]![0]).toEqual([expect.objectContaining({ id: "synthetic" })]);
});
it("Folders ZIP fallback consumes actual omission counts instead of selected length", async () => {
  state.build.mockResolvedValue({ zip: new Uint8Array([1]), pdfs: 0, omitted: 1 });
  const Component = (FoldersRoute as unknown as MockRoute).component;
  render(<Component />);
  fireEvent.click(screen.getByText("Save a copy or export reports"));
  fireEvent.click(screen.getByRole("button", { name: /Save organized copy/ }));
  await waitFor(() =>
    expect(state.warning).toHaveBeenCalledWith(
      expect.stringContaining("0 verified PDFs included; 1 omitted"),
    ),
  );
  expect(state.setBusy).toHaveBeenLastCalledWith(null);
  expect(state.log).not.toHaveBeenCalledWith("success", expect.anything(), expect.anything());
});
it.each([
  ["csv", "generate-throw"],
  ["csv", "request-throw"],
  ["csv", "success"],
  ["html", "generate-throw"],
  ["html", "request-throw"],
  ["html", "success"],
] as const)(
  "standalone %s metadata export handles %s without a delivery claim",
  (format, outcome) => {
    const generate = format === "csv" ? state.csv : state.html;
    generate.mockReturnValue("SYNTHETIC metadata-only export");
    if (outcome === "generate-throw")
      generate.mockImplementation(() => {
        throw Error("SYNTHETIC private generation detail");
      });
    if (outcome === "request-throw")
      state.download.mockImplementation(() => {
        throw Error("SYNTHETIC private request detail");
      });
    const Component = (ExportsRoute as unknown as MockRoute).component;
    render(<Component />);
    const more = screen.getByText(/Other downloads/);
    expect(more.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "Download inspection ZIP" })).toBeVisible();
    fireEvent.click(more);
    const button = screen.getByRole("button", {
      name: format === "csv" ? "Download CSV" : "Download summary",
    });
    expect(
      screen.getByText(
        format === "csv" ? /A spreadsheet of every report/ : /ready to print for your binder/,
      ),
    ).toHaveTextContent("PDFs are not included");
    expect(() => fireEvent.click(button)).not.toThrow();
    expect(button).toBeEnabled();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(state.success).not.toHaveBeenCalled();
    expect(state.warning).not.toHaveBeenCalled();
    expect(state.build).not.toHaveBeenCalled();
    if (outcome === "success") expect(state.error).not.toHaveBeenCalled();
    else
      expect(state.error).toHaveBeenCalledWith(
        `Could not download the ${format === "csv" ? "report list" : "summary"}. Please try again.`,
      );
    if (outcome === "generate-throw") expect(state.download).not.toHaveBeenCalled();
    else
      expect(state.download).toHaveBeenCalledWith(
        format === "csv" ? "Report list.csv" : "Report Summary.html",
        "SYNTHETIC metadata-only export",
        format === "csv" ? "text/csv" : "text/html",
      );
  },
);
it.each(["reject", "success"])(
  "portable caller %s releases state and makes no delivery claim",
  async (outcome) => {
    if (outcome === "reject") state.usb.mockRejectedValue(Error("SYNTHETIC package failure"));
    else state.usb.mockResolvedValue(new Uint8Array([1]));
    const Component = (SettingsRoute as unknown as MockRoute).component;
    render(<Component />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Advanced" }));
    fireEvent.click(screen.getByRole("tab", { name: "Advanced" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Download USB folders and shortcut" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Download USB folders and shortcut" }),
      ).toBeEnabled(),
    );
    if (outcome === "reject") expect(state.error).toHaveBeenCalled();
    else
      expect(state.log).toHaveBeenCalledWith(
        "info",
        "settings",
        expect.stringContaining("delivery not confirmed. No PDFs included"),
      );
  },
);
