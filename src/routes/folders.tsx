import { RefreshClock } from "@/components/qa/RefreshClock";
import { RefreshResult } from "@/components/qa/RefreshResult";
import { requestFolderRefresh } from "@/components/qa/settings/connection";
import { UnitFilter } from "@/components/qa/UnitFilter";
import { unitFilter, reportsForUnit } from "@/lib/qa-unit-views";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronRight, Folder, FolderOpen, FolderInput, Download, Library } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useConnection } from "@/components/qa/LiveLog";
import { Button } from "@/components/ui/button";
import { PageHeader, Pill } from "@/components/qa/ui";
import { useQa } from "@/lib/qa-store";
import { log } from "@/lib/qa-logger";
import { picker, useFolderReader } from "@/components/qa/useFolderReader";
import { FolderExplorer } from "@/components/qa/FolderExplorer";
import {
  buildTree,
  buildZip,
  buildExportFiles,
  writeExportDirectory,
  download,
  type TreeNode,
} from "@/lib/qa-library";
import { desktop } from "@/lib/qa-desktop";

export const Route = createFileRoute("/folders")({
  validateSearch: (search): { unit?: string | undefined } => ({ unit: unitFilter(search["unit"]) }),
  head: () => ({
    meta: [
      { title: "Folders — CT QA Manager" },
      {
        name: "description",
        content:
          "Open a folder of CT QA reports and see them sorted by scanner, year, month and report type.",
      },
      { property: "og:title", content: "Folders — CT QA Manager" },
      {
        property: "og:description",
        content: "Organized QA report library by scanner, year and month.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Folders,
});

function Folders() {
  const { reports: allReports, config } = useQa();
  const unit = Route.useSearch().unit;
  const navigate = Route.useNavigate();
  const reports = reportsForUnit(allReports, config, unit);
  const bridge = desktop();
  const [view, setView] = useState<"folders" | "tree">("folders");
  const [source, setSource] = useState<"all" | "local">("all");
  const shown = useMemo(
    () => (source === "local" ? reports.filter((r) => r.source === "uploaded") : reports),
    [reports, source],
  );
  const tree = useMemo(() => (view === "tree" ? buildTree(shown) : null), [shown, view]);
  const localCount = reports.filter((r) => r.source === "uploaded" && r.originalUrl).length;

  const { busy, setBusy, openFolder, inputEl } = useFolderReader(() => setSource("local"));

  const reading = useConnection().state === "reading";
  async function saveOrganized() {
    const p = picker();
    const local = reports;
    if (!local.length) {
      toast.error("Open a folder of reports first.");
      return;
    }
    try {
      if (!p) {
        setBusy("Building ZIP…");
        const { zip, pdfs, omitted } = await buildZip(local, "QA Library", config);
        download("QA-Library.zip", zip, "application/zip");
        const message = `ZIP prepared: ${pdfs} verified PDFs included; ${omitted} omitted. Download requested; delivery is not confirmed.`;
        if (omitted) toast.warning(message);
        else toast.success(message);
        log(omitted ? "warning" : "info", "folder", message);
        return;
      }
      const root = await p({ mode: "readwrite" });
      setBusy("Verifying export PDFs…");
      const prepared = await buildExportFiles(local, "QA Library", config);
      setBusy("Writing export files…");
      await writeExportDirectory(root, prepared.files);
      const message = `Organized export written: ${prepared.pdfs} verified PDFs included; ${prepared.omitted} omitted. See its inventory for reasons.`;
      if (prepared.omitted) toast.warning(message);
      else toast.success(message);
      log(prepared.omitted ? "warning" : "info", "folder", message);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error(error instanceof Error ? error.message : "Could not save organized PDFs");
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="qa-page">
      <UnitFilter
        value={unit}
        onChange={(unit) => {
          setSource("all");
          void navigate({ search: (current) => ({ ...current, unit }) });
        }}
      />
      <PageHeader eyebrow="Folders" title="Report library">
        <div className="flex flex-wrap gap-2">
          {bridge && (
            <Button variant="outline" onClick={requestFolderRefresh} disabled={!!busy || reading}>
              Refresh now
            </Button>
          )}
          {bridge && (
            <Button
              variant="outline"
              onClick={() =>
                void bridge.openLibrary().then(
                  ({ ok, error }) => {
                    if (!ok) toast.error(error ?? "The saved PDFs folder could not be opened");
                  },
                  () => toast.error("The saved PDFs folder could not be opened"),
                )
              }
            >
              <Library />
              Open saved PDFs
            </Button>
          )}
          <Button onClick={openFolder} disabled={!!busy || reading}>
            <FolderOpen />
            Import from folder
          </Button>
        </div>
      </PageHeader>
      <RefreshResult />
      {inputEl}
      {bridge && (
        <p className="mb-4 text-sm text-muted-foreground">
          {config.sync === "launch"
            ? "Automatic refresh is off. In Settings → General → Check folders, select an interval and save."
            : `Windows checks local folders for changes and scans enabled folders every ${config.sync} minute${config.sync === "1" ? "" : "s"}. `}
          {config.sync !== "launch" && <RefreshClock />}
        </p>
      )}

      <div className="mb-5 grid gap-3 rounded-lg border bg-card p-4 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
        <p className="text-muted-foreground">
          Save an organized copy of the available PDFs. To choose a month or include a spreadsheet,{" "}
          <button
            className="font-medium text-primary underline"
            onClick={() => void navigate({ to: "/exports", search: { unit } })}
            disabled={!!busy}
          >
            open Exports
          </button>
          .
        </p>
        <Button
          variant="outline"
          onClick={saveOrganized}
          disabled={!!busy || reading || !localCount}
        >
          {picker() ? <FolderInput /> : <Download />}
          {reading ? "Wait, still reading PDFs…" : "Save organized copy"}
        </Button>
        {busy && <p className="font-mono text-xs text-muted-foreground sm:col-span-2">{busy}</p>}
      </div>

      <div className="mb-3 flex flex-wrap gap-2">
        <div className="ml-auto flex gap-1 rounded-md border p-0.5 order-last">
          <Button
            variant={view === "folders" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setView("folders")}
          >
            Folder view
          </Button>
          <Button
            variant={view === "tree" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setView("tree")}
          >
            List view
          </Button>
        </div>
        <Button
          variant={source === "all" ? "default" : "outline"}
          size="sm"
          onClick={() => setSource("all")}
        >
          All reports
        </Button>
        {reports.some((report) => report.source !== "uploaded") && (
          <Button
            variant={source === "local" ? "default" : "outline"}
            size="sm"
            onClick={() => setSource("local")}
          >
            Imported PDFs
          </Button>
        )}
      </div>
      {!tree ? (
        <FolderExplorer
          key={JSON.stringify([unit, source])}
          reports={shown}
          openScanner={!!unit && unit !== "legacy"}
        />
      ) : (
        <div className="rounded-lg border bg-card p-2">
          {tree.children.size === 0 ? (
            <p className="p-6 text-center text-muted-foreground">
              Import a folder of QA PDFs to start the library.
            </p>
          ) : (
            [...tree.children.values()].map((n) => <Node key={n.name} node={n} depth={0} />)
          )}
        </div>
      )}
    </div>
  );
}

function Node({ node, depth }: { node: TreeNode; depth: number }) {
  const [open, setOpen] = useState(depth === 0);
  const kids = [...node.children.values()].sort((a, b) =>
    depth === 0 ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name),
  );
  return (
    <div>
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted"
        style={{ paddingLeft: 8 + depth * 18 }}
      >
        {kids.length ? (
          <ChevronRight
            className={`size-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          />
        ) : (
          <span className="w-4" />
        )}
        {open ? (
          <FolderOpen className="size-4 shrink-0 text-primary" />
        ) : (
          <Folder className="size-4 shrink-0 text-primary" />
        )}
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {node.notOk > 0 && <Pill tone="bad">{node.notOk} NOT OK</Pill>}
        <span className="font-mono text-xs text-muted-foreground">{node.count} PDF</span>
      </button>
      {open && kids.map((k) => <Node key={k.name} node={k} depth={depth + 1} />)}
    </div>
  );
}
