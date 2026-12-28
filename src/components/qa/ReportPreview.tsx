import { ReadingQuality } from "./ReadingQuality";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { useQa } from "@/lib/qa-store";
import { unitLabel } from "@/lib/qa-identity";
import { filingLabel } from "@/lib/qa-triage";
import { tidyFileName } from "@/lib/qa-library";
import { useState } from "react";
import { ExternalLink, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { METRICS, isOutOfLimit, scannerById, type Report } from "@/lib/qa-data";
import { Pill } from "./ui";
import { QA_ALERTS, reportAlert, strongestPrintedStatus } from "@/lib/qa-report-status";

const format = (value: number, unit: string) => unit === "1/HUcm" ? value.toExponential(2) : String(value);

export function ReportPreview({ report, highlightPage, initialView = "readings" }: { report: Report; highlightPage?: number; initialView?: "readings" | "pdf" }) {
  const scanner = scannerById(report.scanner);
  const qa=useQa();
  const [assignUnit,setAssignUnit]=useState("");
  const [identityError,setIdentityError]=useState<string|null>(null);
  const [tube, setTube] = useState("all");
  const [showPdf, setShowPdf] = useState(initialView === "pdf" && Boolean(report.originalUrl));
  const tubes = [...new Set(report.measurements.flatMap(m => m.tube ? [m.tube] : []))];
  const pages = Array.from({ length: report.pages }, (_, i) => i + 1);
  const status = strongestPrintedStatus(report);
  const alert = reportAlert(report);
  const assigned = report.identity?.state === "assigned";
  const anyContent = report.measurements.length > 0 || Boolean(report.printedSections?.length);
  const pdfUrl = report.originalUrl && highlightPage && highlightPage <= report.pages ? `${report.originalUrl.split("#")[0]}#page=${highlightPage}` : report.originalUrl;
  return (
    <div className="min-w-0 space-y-3">
      {/* Reports match their scanner by themselves, so moving one is tucked away. */}
      <details className="text-sm" open={!assigned}>
        <summary className="cursor-pointer text-muted-foreground">{assigned ? "Change scanner" : "Not matched to a scanner yet"}</summary>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select aria-label="Scanner for this report" className="h-9 rounded-md border bg-card px-2" value={assignUnit} onChange={e=>setAssignUnit(e.target.value)}><option value="">Choose a scanner</option>{qa.config.units.filter(u=>u.model===report.scanner&&!u.retired&&!u.provisional).map(u=><option key={u.id} value={u.id}>{unitDisplayName(u,qa.config.units)}</option>)}</select>
          <Button size="sm" variant="outline" disabled={!assignUnit||!qa.settingsReady} onClick={()=>{void qa.assignReport(report.id,assignUnit).then(()=>setIdentityError(null)).catch(error=>setIdentityError(String(error)));}}>Move to this scanner</Button>
          <span className="text-xs text-muted-foreground">The report and its filing stay the same.</span>
        </div>
      </details>
      {identityError&&<p role="alert" className="text-sm text-destructive">{identityError}</p>}
      <header className="space-y-2 border-b pb-3">
        <h2 className="break-words text-lg font-semibold">{unitLabel(report,qa.config)} · {scanner.model}</h2>
        <p className="font-mono text-xs text-muted-foreground">{report.date} · {report.time}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={status === "NOT OK" ? "bad" : status === "Aborted" ? "warn" : status === "OK" ? "ok" : "muted"}>{status === "Aborted" ? "Aborted" : status === "Not available" ? "Printed result unavailable" : `Printed ${status}`}</Pill>
          {status !== (report.printedStatus ?? "Not available") && (
            <span className="text-sm">A section differs from the overall result ({report.printedStatus ?? "Not available"}). Check the PDF.</span>
          )}
          {alert === "out-of-limit" && <Pill tone={QA_ALERTS[alert].tone}>{QA_ALERTS[alert].label}</Pill>}
          <Pill tone="muted">{filingLabel(report)}</Pill>
        </div>
        <ReadingQuality report={report} />
        {report.originalUrl
          ? <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={showPdf ? "default" : "outline"} aria-pressed={showPdf} onClick={() => setShowPdf(v => !v)}><FileText />{showPdf ? "Show readings" : "View PDF"}</Button>
              <Button asChild variant="outline" size="sm"><a href={report.originalUrl} download={tidyFileName(report)}>Save PDF</a></Button>
              <Button asChild variant="ghost" size="sm"><a href={pdfUrl} target="_blank" rel="noreferrer">Open separately <ExternalLink /></a></Button>
            </div>
          : <p className="text-xs text-muted-foreground">Original PDF unavailable. Reopen it from its source folder.</p>}
        {!showPdf && tubes.length > 1 && <div className="flex flex-wrap gap-2" aria-label="Tube filter">{["all", ...tubes].map(t => <Button key={t} size="sm" variant={tube === t ? "default" : "outline"} aria-pressed={tube === t} onClick={() => setTube(t)}>{t === "all" ? "Both tubes" : `Tube ${t}`}</Button>)}</div>}
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">File details</summary>
          <p className="mt-1 break-all font-mono">{report.fileName}</p>
          {report.contentVariantOf?.length?<p>Different PDF bytes shared this printed name/time. The earlier reports and this separate record were retained.</p>:null}
          {report.importRelativePath&&<p>Source relative path: {report.importRelativePath}</p>}
          {report.extractionNotes?.map((note) => <p key={note} className="mt-1">{note}</p>)}
        </details>
      </header>
      {showPdf && pdfUrl && <iframe title={`PDF ${report.fileName}`} src={pdfUrl} className="h-[75vh] w-full rounded-md border bg-card" />}
      {!showPdf && pages.map(page => {
        const ms = report.measurements.filter(m => m.page === page && (tube === "all" || !m.tube || m.tube === tube));
        const sections = report.printedSections?.filter(s => s.page === page) ?? [];
        // An empty page is skipped, unless nothing at all was read: then page 1 says so.
        if (!ms.length && !sections.length && (page !== 1 || anyContent)) return null;
        return <section key={page} id={`page-${page}`} aria-label={`Page ${page}`} className={`min-w-0 rounded-md border bg-card p-4 text-sm ${highlightPage === page ? "ring-2 ring-primary" : ""}`}>
          <div className="flex flex-wrap justify-between gap-2 border-b pb-2 font-mono text-xs text-muted-foreground"><span>SIEMENS · {report.software ?? scanner.software}</span><span>Page {page}/{report.pages}</span></div>
          {!ms.length && !sections.length && <p className="mt-3 text-muted-foreground">No results could be read from this report. Open the PDF to see it.</p>}
          {sections.length > 0 && <ul className="my-3 space-y-2">{sections.map((s, i) => <li key={i} className="flex flex-wrap items-center justify-between gap-2"><span>{s.label}</span><Pill tone={s.status === "NOT OK" ? "bad" : s.status === "Aborted" ? "warn" : s.status === "OK" ? "ok" : "muted"}>{s.status}</Pill></li>)}</ul>}
          {ms.length > 0 && <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[640px] text-left">
            <thead className="text-xs text-muted-foreground"><tr>{["Test / context", "Value", "Reference", "Limits", "Result"].map(h => <th key={h} className="px-2 py-2 font-normal">{h}</th>)}</tr></thead>
            <tbody>{ms.map((m, i) => <tr key={i} className={`border-t ${isOutOfLimit(m) ? "text-destructive" : ""}`}>
              <td className="max-w-64 px-2 py-2"><span className="font-medium">{METRICS.find(x => x.id === m.metric)?.label}</span><span className="block text-xs text-muted-foreground">{m.context}</span></td>
              <td className="whitespace-nowrap px-2 py-2 font-mono text-xs">{format(m.value, m.unit)} {m.unit}</td>
              <td className="px-2 py-2 font-mono text-xs">{m.baseline === null ? "—" : format(m.baseline, m.unit)}{m.referenceDate && <span className="block text-muted-foreground">{m.referenceDate}</span>}</td>
              <td className="whitespace-nowrap px-2 py-2 font-mono text-xs">{format(m.lower, m.unit)} … {format(m.upper, m.unit)}<span className="block text-muted-foreground">Printed · {m.unit}</span></td>
              <td className="px-2 py-2 text-xs">{isOutOfLimit(m) ? "Out of limit" : "Within limits"}</td>
            </tr>)}</tbody>
          </table></div>}
        </section>;
      })}
    </div>
  );
}
