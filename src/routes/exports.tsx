import { strongestPrintedStatus } from "@/lib/qa-report-status";
import { MoreOptions } from "@/components/qa/MoreOptions";
import { log } from "@/lib/qa-logger";
import { UnitFilter } from "@/components/qa/UnitFilter";
import { modelFilter, unitFilter, reportsForUnit } from "@/lib/qa-unit-views";
import { createFileRoute } from "@tanstack/react-router";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/qa/ui";
import { SCANNERS, type ScannerId } from "@/lib/qa-data";
import { useQa } from "@/lib/qa-store";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { useConnection } from "@/components/qa/LiveLog";
import { buildCsv, buildSummaryHtml, buildZip, download } from "@/lib/qa-library";

export const Route = createFileRoute("/exports")({
  validateSearch: (search): { unit?: string | undefined } => ({ unit: unitFilter(search["unit"]) }),
  head: () => ({
    meta: [
      { title: "Exports — CT QA Manager" },
      {
        name: "description",
        content: "Export filtered CT QA reports as a ZIP with a spreadsheet and printable summary.",
      },
      { property: "og:title", content: "Exports — CT QA Manager" },
      {
        property: "og:description",
        content: "Build QA export packages by scanner, year, month and type.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Exports,
});

const sel = "h-10 max-w-full rounded-md border bg-card px-2 text-sm";

function Exports() {
  const { reports: allReports, config, history = [], today } = useQa();
  const unit = Route.useSearch().unit;
  const navigate = Route.useNavigate();
  const reports = useMemo(
    () => reportsForUnit(allReports, config, unit),
    [allReports, config, unit],
  );
  const [model, setScanner] = useState<ScannerId | "all">("all");
  const scanner = modelFilter(unit, model === "all" ? undefined : model) ?? "all";
  const [year, setYear] = useState("all");
  const [month, setMonth] = useState("all");
  const [type, setType] = useState("all");
  const [status, setStatus] = useState("all");
  function clearFilters() {
    setScanner("all");
    setYear("all");
    setMonth("all");
    setType("all");
    setStatus("all");
  }
  const active = [scanner, year, month, type, status].filter((v) => v !== "all").length;
  const [busy, setBusy] = useState(false);
  const years = useMemo(
    () => [...new Set(reports.map((r) => r.date.slice(0, 4)))].sort().reverse(),
    [reports],
  );
  const list = useMemo(
    () =>
      reports.filter(
        (r) =>
          (scanner === "all" || r.scanner === scanner) &&
          (year === "all" || r.date.startsWith(year)) &&
          (month === "all" || r.date.slice(5, 7) === month) &&
          (type === "all" || r.type === type) &&
          (status === "all" || strongestPrintedStatus(r) === status),
      ),
    [reports, scanner, year, month, type, status],
  );
  const chosen = config.units.find((u) => u.id === unit);
  const exported = chosen
    ? unitDisplayName(chosen, config.units)
    : unit === "legacy"
      ? `Unassigned${scanner === "all" ? "" : ` ${SCANNERS.find((s) => s.id === scanner)?.name}`}`
      : unit
        ? "Unknown scanner"
        : "All scanners";
  const monthName = (value: string) =>
    new Date(`2000-${value}-01T00:00:00Z`).toLocaleString("en-US", {
      month: "long",
      timeZone: "UTC",
    });

  const title = [
    "CT QA export",
    exported,
    month === "all" ? undefined : monthName(month),
    year === "all" ? "All years" : year,
    type === "all" ? undefined : type,
    status === "all" ? undefined : "Printed " + status,
  ]
    .filter(Boolean)
    .join(" · ");
  const conn = useConnection();
  const reading = conn.state === "reading";
  const withPdf = list.filter((r) => r.originalUrl).length;
  const flagged = list.filter((r) => strongestPrintedStatus(r) === "NOT OK").length;
  const [receipt, setReceipt] = useState("");
  function period(previous: boolean) {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth() - (previous ? 1 : 0), 1);
    setYear(String(date.getFullYear()));
    setMonth(String(date.getMonth() + 1).padStart(2, "0"));
  }
  async function zip(inspection = false) {
    setReceipt("");
    setBusy(true);
    try {
      const { zip, pdfs, omitted } = await buildZip(
        list,
        title,
        config,
        inspection ? { history, today } : undefined,
      );
      download(
        inspection ? "CTQA-Inspection-" + today + ".zip" : "CTQA-Export.zip",
        zip,
        "application/zip",
      );
      const result = pdfs + " verified PDFs included · " + omitted + " omitted";
      log(omitted ? "warning" : "info", "app", "ZIP download requested · " + result);
      setReceipt(
        (inspection ? "Last inspection ZIP request · " : "Last ZIP request · ") +
          title +
          " · " +
          result +
          ". " +
          (omitted ? "Check the inventory for reasons. " : "") +
          "Check your download folder to confirm delivery.",
      );
      if (omitted)
        toast.warning(
          `ZIP prepared: ${pdfs} verified PDFs included; ${omitted} omitted. See the inventory for reasons. Download requested; delivery is not confirmed.`,
        );
      else
        toast.success(
          `ZIP prepared: ${pdfs} verified PDFs included. Download requested; delivery is not confirmed.`,
        );
    } catch (error) {
      log("error", "app", "ZIP export failed. Check the selected reports and try again.");
      toast.error(error instanceof Error ? error.message : "Could not build the ZIP");
    } finally {
      setBusy(false);
    }
  }

  function exportMetadata(format: "csv" | "html") {
    try {
      if (format === "csv") download("Report list.csv", buildCsv(list, config), "text/csv");
      else download("Report Summary.html", buildSummaryHtml(list, title, config), "text/html");
      log(
        "info",
        "app",
        format.toUpperCase() + " download requested · " + list.length + " reports",
      );
    } catch {
      log("error", "app", format.toUpperCase() + " export failed.");
      toast.error(
        `Could not download the ${format === "csv" ? "report list" : "summary"}. Please try again.`,
      );
    }
  }

  return (
    <div className="qa-page">
      <UnitFilter
        value={unit}
        onChange={(unit) => {
          setScanner("all");
          void navigate({ search: { unit } });
        }}
      />
      <PageHeader
        eyebrow="Exports"
        title={`${list.length} ${list.length === 1 ? "report" : "reports"} selected`}
      />
      <p className="-mt-2 mb-4 text-sm text-muted-foreground">
        <strong>{exported}</strong> · {withPdf} of {list.length} reports have a linked PDF. If the
        ZIP cannot include a PDF, its list says which one and why.
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => period(false)}>
          This month
        </Button>
        <Button size="sm" variant="outline" onClick={() => period(true)}>
          Previous month
        </Button>
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-2" aria-label="Export filters">
        {unit === "legacy" && (
          <select
            className={sel}
            value={scanner}
            onChange={(e) => setScanner(e.target.value as ScannerId | "all")}
            aria-label="Scanner model"
          >
            <option value="all">All models</option>
            {SCANNERS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <select
          className={sel}
          value={year}
          onChange={(e) => setYear(e.target.value)}
          aria-label="Year"
        >
          <option value="all">All years</option>
          {year !== "all" && !years.includes(year) && (
            <option value={year}>{year} (no reports)</option>
          )}
          {years.map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
        <select
          className={sel}
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          aria-label="Month"
        >
          <option value="all">All months</option>
          {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")).map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </select>
        <select
          className={sel}
          value={type}
          onChange={(e) => setType(e.target.value)}
          aria-label="Type"
        >
          <option value="all">All types</option>
          <option>Daily</option>
          <option>Monthly</option>
          <option>Other</option>
        </select>
        <select
          className={sel}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Printed result"
        >
          <option value="all">Any printed result</option>
          <option>OK</option>
          <option>NOT OK</option>
          <option>Aborted</option>
          <option>Not available</option>
        </select>
        {active > 0 && (
          <Button variant="ghost" className="h-11" onClick={clearFilters}>
            Clear
          </Button>
        )}
      </div>
      <section aria-label="Export preview" className="mb-5 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <strong>Selection preview</strong>
          {["Daily", "Monthly", "Other"].map((kind) => (
            <span key={kind}>
              {kind} · {list.filter((r) => r.type === kind).length}
            </span>
          ))}
          <span className={flagged ? "font-semibold text-destructive" : ""}>
            Printed NOT OK · {flagged}
          </span>
        </div>
        {!list.length ? (
          <p className="mt-2 text-sm">
            No reports match this selection. Check the scanner and date filters.
          </p>
        ) : (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer font-medium text-primary">
              Preview up to 20 reports
            </summary>
            <ul className="mt-2 max-h-56 divide-y overflow-y-auto">
              {list.slice(0, 20).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 py-2">
                  <span>{r.date}</span>
                  <span>{r.type}</span>
                  <span className="min-w-0 flex-1 break-all">{r.fileName}</span>
                  <strong>{strongestPrintedStatus(r)}</strong>
                </li>
              ))}
            </ul>
          </details>
        )}
        {list.length > withPdf && (
          <p className="mt-2 text-sm font-medium">
            {list.length - withPdf} without a linked PDF. Check the ZIP inventory for omissions.
          </p>
        )}
        {reading && (
          <p role="status" className="mt-2 text-sm">
            Scanning in progress. Counts may change before the scan finishes.
          </p>
        )}
      </section>
      <section className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 p-5">
        <div className="min-w-0 flex-1 basis-80">
          <h2 className="text-lg font-semibold">Inspection package</h2>
          <p className="text-sm text-muted-foreground">
            One ZIP with verified PDFs, a report list, summary, filing history when available (notes
            excluded) and a completeness check by scanner and month. Check the inventory for missing
            files.
          </p>
        </div>
        <Button disabled={busy || reading || !list.length} onClick={() => void zip(true)}>
          Download inspection ZIP
        </Button>
      </section>
      <MoreOptions title="Other downloads · PDF folders, spreadsheet or printable summary">
        <div className="grid gap-3 sm:grid-cols-3">
          <ExportCard
            icon={<Download />}
            title="Full package (ZIP)"
            text="Copies of the PDFs in scanner / year / month folders, plus the list and summary."
            onClick={() => void zip()}
            disabled={busy || reading || !list.length}
            label={reading ? "Wait, still reading PDFs…" : busy ? "Building…" : "Download ZIP"}
          />
          <ExportCard
            icon={<FileSpreadsheet />}
            title="Report list (CSV)"
            text="A spreadsheet of every report: scanner, date, filing and printed result. PDFs are not included."
            onClick={() => exportMetadata("csv")}
            disabled={!list.length}
            label="Download CSV"
          />
          <ExportCard
            icon={<FileText />}
            title="Printable summary"
            text="Manager charts and a report inventory, ready to print for your binder. PDFs are not included."
            onClick={() => exportMetadata("html")}
            disabled={!list.length}
            label="Download summary"
          />
        </div>
      </MoreOptions>
      {receipt && (
        <p role="status" className="mt-3 rounded-lg border bg-muted/40 p-3 text-sm">
          {receipt}
        </p>
      )}
    </div>
  );
}

function ExportCard({
  icon,
  title,
  text,
  label,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
  label: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2 font-medium text-primary">
        {icon}
        <span className="text-foreground">{title}</span>
      </div>
      <p className="flex-1 text-sm text-muted-foreground">{text}</p>
      <Button onClick={onClick} disabled={disabled}>
        {label}
      </Button>
    </div>
  );
}
