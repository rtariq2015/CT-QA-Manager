import { MoreOptions } from "@/components/qa/MoreOptions";
import { scannerColors } from "@/lib/qa-scanner-colors";
import { unitLabel, unitScope } from "@/lib/qa-identity";
import { FilingHistory } from "@/components/qa/FilingHistory";
import { UnitFilter } from "@/components/qa/UnitFilter";
import { countByUnit, modelFilter, unitFilter, reportsForUnit } from "@/lib/qa-unit-views";
import { FailedImports } from "@/components/qa/FailedImports";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronDown, ChevronLeft, ChevronRight, Undo2, X } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReviewKeyboardEvent,
} from "react";
import { toast } from "sonner";
import {
  METRICS,
  isOutOfLimit,
  SCANNERS,
  scannerById,
  type ReportType,
  type ScannerId,
} from "@/lib/qa-data";
import { matchingReviewReports, reviewMatchKey } from "@/lib/qa-review-matching";
import { useQa } from "@/lib/qa-store";
import { reportReviewLane, reviewAction, reviewReason } from "@/lib/qa-triage";
import { laterPassingRepeat } from "@/lib/qa-repeat";
import { PageHeader, ScannerDot } from "@/components/qa/ui";
import { ReportPreview } from "@/components/qa/ReportPreview";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { QA_ALERTS, reportAlert, strongestPrintedStatus } from "@/lib/qa-report-status";
import { monthFilter, scannerFilter } from "@/lib/qa-route-filters";

const REVIEW_LANES = ["exceptions", "filing", "failed"] as const;
type ReviewSearch = {
  unit?: string | undefined;
  scanner?: ScannerId | undefined;
  month?: string | undefined;
  lane?: (typeof REVIEW_LANES)[number] | undefined;
};

export const Route = createFileRoute("/review")({
  validateSearch: (search): ReviewSearch => ({
    unit: unitFilter(search["unit"]),
    scanner: scannerFilter(search["scanner"]),
    month: monthFilter(search["month"]),
    lane: REVIEW_LANES.find((lane) => lane === search["lane"]),
  }),
  head: () => ({
    meta: [
      { title: "Review queue — CT QA Manager" },
      {
        name: "description",
        content: "File QA reports as Daily, Monthly or Other with one key press and instant undo.",
      },
      { property: "og:title", content: "Review queue — CT QA Manager" },
      { property: "og:description", content: "Keyboard-first filing of Siemens CT QA reports." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Review,
});

const CHOICES: { type: ReportType; key: string }[] = [
  { type: "Daily", key: "D" },
  { type: "Monthly", key: "M" },
  { type: "Other", key: "O" },
];

function Review() {
  const {
    pending: allPending,
    failedImports: allFailed,
    file,
    fileMatching,
    undo,
    filingBusy,
    lastFiling,
    config,
    reports,
  } = useQa();
  const unit = Route.useSearch().unit;
  const colors = scannerColors(config.units);
  const pending = reportsForUnit(allPending, config, unit);
  const failedImports = unit
    ? unit === "legacy"
      ? allFailed.filter((f) => !f.binding?.unitId)
      : config.units.some((u) => u.id === unit)
        ? allFailed.filter((f) => f.binding?.unitId === unit)
        : []
    : allFailed;
  const { scanner: model, month, lane: view } = Route.useSearch();
  const scanner = modelFilter(unit, model);
  const navigate = Route.useNavigate();
  const lanes = useMemo(() => {
    const filing: typeof pending = [];
    const exceptions = [];
    for (const report of pending) {
      if (month && !report.date.startsWith(month)) continue;
      if (reportReviewLane(report) === "filing") filing.push(report);
      else {
        const issue = reportAlert(report);
        exceptions.push({ report, rank: issue ? QA_ALERTS[issue].rank : 0 });
      }
    }
    return {
      filing,
      exceptions: exceptions.sort((a, b) => b.rank - a.rank).map(({ report }) => report),
    };
  }, [pending, month]);
  const active =
    view ??
    (lanes.exceptions.length
      ? "exceptions"
      : lanes.filing.length
        ? "filing"
        : failedImports.length
          ? "failed"
          : "exceptions");
  const lane = useMemo(() => (active === "failed" ? [] : lanes[active]), [active, lanes]);
  const scoped = useMemo(
    () => (scanner ? lane.filter((r) => r.scanner === scanner) : lane),
    [scanner, lane],
  );
  const counts: Partial<Record<ScannerId, number>> = {};
  for (const report of lane) counts[report.scanner] = (counts[report.scanner] ?? 0) + 1;
  const [batch, setBatch] = useState<{
    ids: string[];
    key: string;
    names: string[];
    tests: string[];
  }>();
  const [batchType, setBatchType] = useState<ReportType | "">("");
  const reviewRegion = useRef<HTMLDivElement>(null);
  const [currentId, setCurrentId] = useState<string | undefined>();
  const current = scoped.find((r) => r.id === currentId) ?? scoped[0];
  const selectedIndex = current ? scoped.indexOf(current) : -1;
  const selectView = (next: typeof active) => {
    setCurrentId(undefined);
    void navigate({
      search: (search) => ({ ...search, lane: next }),
      replace: true,
      resetScroll: false,
    });
  };
  const selection = (
    <div className="flex flex-wrap gap-2" aria-label="Review inbox views">
      <Button
        size="sm"
        variant={active === "exceptions" ? "default" : "outline"}
        aria-pressed={active === "exceptions"}
        onClick={() => selectView("exceptions")}
      >
        QA exceptions ({lanes.exceptions.length})
      </Button>
      <Button
        size="sm"
        variant={active === "filing" ? "default" : "outline"}
        aria-pressed={active === "filing"}
        onClick={() => selectView("filing")}
      >
        Filing decisions ({lanes.filing.length})
      </Button>
      <Button
        size="sm"
        variant={active === "failed" ? "default" : "outline"}
        aria-pressed={active === "failed"}
        onClick={() => selectView("failed")}
      >
        Import issues ({failedImports.length}){month && " · all dates"}
      </Button>
    </div>
  );
  const unitCounts = useMemo(() => {
    if (active !== "failed")
      return countByUnit(
        allPending.filter(
          (report) =>
            (reportReviewLane(report) === "filing") === (active === "filing") &&
            (!month || report.date.startsWith(month)),
        ),
        config,
      );
    const counts: Record<string, number> = {};
    for (const { binding } of allFailed) {
      const id = binding?.unitId ?? "legacy";
      counts[id] = (counts[id] ?? 0) + 1;
    }
    return counts;
  }, [active, allPending, allFailed, config, month]);
  const matching = useMemo(
    () => (current ? matchingReviewReports(current, scoped) : []),
    [current, scoped],
  );
  const repeat = useMemo(
    () => (current ? laterPassingRepeat(current, reports) : undefined),
    [current, reports],
  );
  const filter = active !== "failed" && (
    <div className="flex flex-wrap items-center gap-2">
      {lane.length > 0 && unit === "legacy" && (
        <label className="flex w-fit items-center gap-2 text-sm font-medium">
          <span className="sr-only">Scanner model</span>
          <select
            value={scanner ?? "all"}
            className="h-9 rounded-md border bg-card px-3 text-sm"
            onChange={(event) => {
              const next = scannerFilter(event.target.value);
              setCurrentId(undefined);
              void navigate({
                search: (search) => ({ ...search, scanner: next }),
                replace: true,
                resetScroll: false,
              });
            }}
          >
            <option value="all">All models ({lane.length})</option>
            {SCANNERS.map((s) => (
              <option value={s.id} key={s.id}>
                {s.name} ({counts[s.id] ?? 0})
              </option>
            ))}
          </select>
        </label>
      )}
      {month && (
        <Button
          variant="outline"
          size="sm"
          aria-label="Clear month filter"
          onClick={() =>
            void navigate({ search: (search) => ({ ...search, month: undefined }), replace: true })
          }
        >
          {month}
          <X />
        </Button>
      )}
    </div>
  );

  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  }, [undo]);
  // After an update, saved reports are checked once at start and filing waits for that.
  const wait = () => toast.info("Saved reports are being checked. Try again in a moment.");
  const undoFiling = async (expectedBatchId?: number) => {
    if (filingBusy) {
      wait();
      return;
    }
    try {
      const filing = await undoRef.current(expectedBatchId);
      if (filing) setCurrentId(filing.id);
    } catch (error) {
      toast.error("Could not undo filing", { description: String(error) });
    }
  };

  const [notes, setNotes] = useState(new Map<string, string>());
  const draftNote = current ? (notes.get(current.id) ?? "") : "";
  const doFile = async (type: ReportType, acknowledged = false) => {
    if (!current || active === "failed") return;
    if (filingBusy) {
      wait();
      return;
    }
    const idx = scoped.indexOf(current);
    const next = scoped[idx + 1] ?? scoped[idx - 1];
    try {
      if (
        !(await (draftNote.trim()
          ? file(current.id, type, acknowledged, draftNote.trim())
          : acknowledged
            ? file(current.id, type, true)
            : file(current.id, type)))
      ) {
        wait();
        return;
      }
      setNotes((old) => {
        const map = new Map(old);
        map.delete(current.id);
        return map;
      });
      setCurrentId(next?.id);
      toast.success(acknowledged ? "Report acknowledged" : `Filed as ${type}`, {
        description: current.fileName,
        action: { label: "Undo", onClick: () => void undoFiling() },
      });
    } catch (error) {
      toast.error("Could not file this PDF", { description: String(error) });
    }
  };

  const showMatches = () => {
    const key = current && reviewMatchKey(current);
    if (!key || matching.length < 2) return;
    setBatch({
      key,
      ids: matching.map((r) => r.id),
      names: matching.map((r) => r.fileName),
      tests: current.printedSections?.map((section) => section.label) ?? [],
    });
    setBatchType("");
  };

  const confirmBatch = async () => {
    if (!batch || !batchType) return;
    if (filingBusy) {
      wait();
      return;
    }
    const result = await fileMatching(batch.ids, batch.key, batchType);
    setBatch(undefined);
    if (result.stopped)
      toast.warning(
        `${result.filed} of ${batch.ids.length} filed. Review the remaining reports and try again.`,
        result.filed
          ? {
              action: { label: "Undo group", onClick: () => void undoFiling(result.batchId) },
            }
          : undefined,
      );
    else
      toast.success(`Filed ${result.filed} reports as ${batchType}`, {
        action: { label: "Undo group", onClick: () => void undoFiling(result.batchId) },
      });
  };

  const onReviewKey = (event: ReviewKeyboardEvent<HTMLDivElement>) => {
    const region = reviewRegion.current,
      target = event.target,
      focus = document.activeElement;
    if (
      !region ||
      !(target instanceof Element) ||
      !focus ||
      !region.contains(target) ||
      !region.contains(focus)
    )
      return;
    if (
      active === "failed" ||
      batch ||
      filingBusy ||
      event.defaultPrevented ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const unavailable = (element: Element) => {
      for (let node: Element | null = element; node; node = node.parentElement) {
        if (node.matches('[hidden],[inert],[aria-hidden="true"]')) return true;
        const style = getComputedStyle(node);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse"
        )
          return true;
      }
      return false;
    };
    if (unavailable(region) || unavailable(target) || unavailable(focus)) return;
    const widget =
      'input,select,textarea,button,a[href],summary,iframe,object,embed,[contenteditable],[role="textbox"],[role="combobox"],[role="button"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="listbox"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],[role="slider"],[role="spinbutton"],[role="tab"],[role="tablist"],[role="tree"],[role="grid"],[data-radix-popper-content-wrapper]';
    if (target.closest(widget) || focus.closest(widget)) return;
    const key = event.key.toUpperCase(),
      choice = CHOICES.find((item) => item.key === key);
    if (choice && current) {
      event.preventDefault();
      void doFile(choice.type);
    } else if (key === "Z" && lastFiling) {
      event.preventDefault();
      void undoFiling();
    } else if ((key === "J" || key === "K") && current) {
      const index = scoped.indexOf(current),
        next = scoped[key === "J" ? index + 1 : index - 1];
      if (next) {
        event.preventDefault();
        setCurrentId(next.id);
      }
    }
  };
  const shortcutRegion = {
    ref: reviewRegion,
    role: "region",
    "aria-label": "Review keyboard area",
    tabIndex: 0,
    onKeyDown: onReviewKey,
  };

  const totalWaiting = allPending.length + allFailed.length;
  const scannerPicker = (
    <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
      <UnitFilter
        counts={unitCounts}
        value={unit}
        onChange={(unit) => {
          setCurrentId(undefined);
          void navigate({ search: (current) => ({ ...current, unit, scanner: undefined }) });
        }}
      />
      {(unit || month) && (
        <button
          type="button"
          className="mb-3 text-sm text-primary underline"
          onClick={() => {
            setCurrentId(undefined);
            void navigate({ search: {} });
          }}
        >
          Show all waiting items ({totalWaiting})
        </button>
      )}
    </div>
  );

  if (active === "failed") {
    return (
      <div
        {...shortcutRegion}
        className="qa-page focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        {scannerPicker}
        <PageHeader eyebrow="Review" title="Import issues" />
        <div className="mb-4">{selection}</div>
        <aside aria-label="Import help" className="mb-4 rounded-lg border bg-muted/40 p-3 text-sm">
          <h2 className="font-semibold">Check why a file could not be imported</h2>
          Choose a file and read the message under its name. Check the original PDF and scanner
          folder. After correcting a folder issue, go to <strong>Folders → Refresh now</strong>.
          Marking an issue reviewed only clears the warning. It does not repair the file. Filing
          shortcuts are off here.
        </aside>
        <FailedImports failures={failedImports} />
        <FilingHistory />
      </div>
    );
  }

  if (!current) {
    return (
      <div
        {...shortcutRegion}
        className="qa-page focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        {scannerPicker}
        <PageHeader
          eyebrow="Review"
          title={
            lane.length
              ? "No reports for this scanner"
              : active === "exceptions"
                ? "No QA exceptions"
                : "No filing decisions"
          }
        />
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {selection}
          {filter}
        </div>
        <p className="rounded-xl border bg-card p-5 text-base">
          {lane.length
            ? "Choose another scanner to continue reviewing."
            : active === "exceptions"
              ? "Reported QA exceptions will appear here."
              : "Recognized reports are filed automatically."}
        </p>
        {lastFiling && (
          <Button
            variant="outline"
            disabled={filingBusy}
            onClick={() => void undoFiling()}
            className="mt-4 inline-flex items-center gap-2 rounded-md border px-4 py-2 hover:bg-muted"
          >
            <Undo2 className="size-4" />
            {lastFiling.batchId ? "Undo last group" : "Undo last filing"}
          </Button>
        )}
        <FilingHistory />
      </div>
    );
  }

  return (
    <div
      {...shortcutRegion}
      className="qa-page focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4"
    >
      {scannerPicker}
      <PageHeader eyebrow="Review" title="QA review">
        {lastFiling && (
          <Button
            variant="outline"
            size="sm"
            disabled={filingBusy}
            onClick={() => void undoFiling()}
          >
            <Undo2 />
            {lastFiling.batchId ? "Undo last group" : "Undo last filing"}
          </Button>
        )}
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        {selection}
        {filter}
      </div>
      <aside
        aria-label="Review help"
        className="mb-4 rounded-xl border border-primary/30 bg-primary/5 px-4 pt-3 pb-1 text-base leading-relaxed"
      >
        <h2 className="font-semibold">
          {active === "exceptions"
            ? "Check the flagged result"
            : "Choose where to file this report"}
        </h2>
        <p>
          Compare the selected report with the original PDF.{" "}
          {current.autoFiled ? (
            <>
              If the category is correct, click <strong>Acknowledge</strong> after review. Otherwise
              use <strong>Change filing</strong>.
            </>
          ) : (
            <>
              Choose <strong>File as</strong> and select Daily, Monthly or Other. If unsure, leave
              it for your QA lead.
            </>
          )}{" "}
          {active === "exceptions" && "Follow your site’s procedure for flagged results. "}
          Filing keeps the printed result unchanged.
        </p>
        <MoreOptions title="Keyboard shortcuts for Review">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => reviewRegion.current?.focus({ preventScroll: true })}
            >
              Use keyboard shortcuts
            </Button>
            <span>
              <Kbd>J</Kbd> Next
            </span>
            <span>
              <Kbd>K</Kbd> Previous
            </span>
            <span className="inline-flex flex-wrap items-center gap-2">
              <strong>File immediately</strong>
              {CHOICES.map(({ type, key }) => (
                <span key={type}>
                  <Kbd>{key}</Kbd> {type}
                </span>
              ))}
            </span>
            {lastFiling && (
              <span>
                <Kbd>Z</Kbd> {lastFiling.batchId ? "Undo last group" : "Undo last filing"}
              </span>
            )}
          </div>
          <p className="mt-1 text-muted-foreground">
            Click Use keyboard shortcuts, then press one letter. Click it again after using a menu,
            button or PDF.
          </p>
        </MoreOptions>
      </aside>
      <div className="grid items-start gap-3 min-[900px]:grid-cols-[minmax(9.5rem,11rem)_minmax(0,1fr)] xl:grid-cols-[12rem_minmax(0,1fr)]">
        <section className="hidden overflow-hidden rounded-lg border bg-card min-[900px]:sticky min-[900px]:top-20 min-[900px]:block">
          <h2 className="border-b px-3 py-2 text-sm font-semibold">
            Queue <span className="text-muted-foreground">· {scoped.length}</span>
          </h2>
          <div className="max-h-[62vh] overflow-y-auto" aria-label="Queue">
            {scoped.map((r) => {
              const issue = reportAlert(r);
              return (
                <Button
                  variant="ghost"
                  key={r.id}
                  aria-pressed={r.id === current.id}
                  onClick={() => setCurrentId(r.id)}
                  className={cn(
                    "flex h-auto w-full flex-col items-start gap-0.5 rounded-none border-b px-3 py-2 text-left last:border-0",
                    r.id === current.id && "bg-accent",
                  )}
                >
                  <span className="flex w-full items-center justify-between gap-1 text-sm">
                    <span className="flex items-center gap-2">
                      <ScannerDot id={r.scanner} color={colors.get(unitScope(r, config) ?? "")} />
                      {unitLabel(r, config)}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {r.date.slice(5)} · {r.time.slice(0, 5)}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "whitespace-normal text-xs",
                      issue && QA_ALERTS[issue].tone === "bad"
                        ? "text-destructive"
                        : "text-muted-foreground",
                    )}
                  >
                    {r.autoFiled ? `${r.type} · ` : ""}
                    {issue && issue !== "review"
                      ? QA_ALERTS[issue].label
                      : r.autoFiled
                        ? "Review needed"
                        : "Filing pending"}
                  </span>
                </Button>
              );
            })}
          </div>
        </section>
        <div className="min-w-0 space-y-4">
          <div className="flex min-w-0 items-center gap-1.5">
            <strong className="hidden text-sm min-[900px]:block">
              Report {selectedIndex + 1} of {scoped.length}
            </strong>
            <Button
              size="icon"
              variant="outline"
              aria-label="Previous report"
              disabled={selectedIndex <= 0}
              onClick={() => setCurrentId(scoped[selectedIndex - 1]?.id)}
            >
              <ChevronLeft />
            </Button>
            <select
              className="h-9 min-w-0 flex-1 truncate rounded-md border bg-card px-2 text-sm"
              aria-label="Select queued report"
              value={current.id}
              onChange={(e) => setCurrentId(e.target.value)}
            >
              {scoped.map((report, index) => (
                <option key={report.id} value={report.id}>
                  {index + 1}/{scoped.length} · {unitLabel(report, config)} · {report.date.slice(5)}{" "}
                  {report.time.slice(0, 5)}
                </option>
              ))}
            </select>
            <Button
              size="icon"
              variant="outline"
              aria-label="Next report"
              disabled={selectedIndex >= scoped.length - 1}
              onClick={() => setCurrentId(scoped[selectedIndex + 1]?.id)}
            >
              <ChevronRight />
            </Button>
          </div>
          <section
            className="space-y-2 rounded-lg border bg-card p-3.5"
            aria-label="Review actions"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p
                className={cn(
                  "text-sm font-semibold",
                  strongestPrintedStatus(current) === "NOT OK" && "text-destructive",
                )}
              >
                {reviewReason(current) ?? "Check this report"}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {current.autoFiled && (
                  <Button
                    size="lg"
                    disabled={filingBusy}
                    onClick={() => void doFile(current.type, true)}
                  >
                    Acknowledge
                  </Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="lg"
                      variant={current.autoFiled ? "outline" : "default"}
                      disabled={filingBusy}
                    >
                      {current.autoFiled ? "Change filing" : "File as"}
                      <ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {CHOICES.map(({ type, key }) => (
                      <DropdownMenuItem key={type} onSelect={() => void doFile(type)}>
                        {type}
                        <Kbd>{key}</Kbd>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                {matching.length > 1 && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={filingBusy || notes.size > 0}
                    onClick={showMatches}
                  >
                    Review {matching.length} matching reports
                  </Button>
                )}
              </div>
            </div>
            <details key={current.id} open={!!draftNote} className="text-sm">
              <summary className="cursor-pointer py-1 font-semibold text-primary">
                Add a review note{draftNote && " · draft"}
              </summary>
              <label className="block space-y-1 text-sm font-medium">
                <span className="sr-only">Review note (optional)</span>
                <input
                  type="text"
                  maxLength={300}
                  value={draftNote}
                  disabled={filingBusy}
                  placeholder="Follow-up taken or next step"
                  className="block w-full rounded-md border bg-background px-3 py-2 font-normal"
                  onChange={(e) => {
                    const text = e.target.value;
                    setNotes((old) => {
                      const map = new Map(old);
                      if (text.trim()) map.set(current.id, text);
                      else map.delete(current.id);
                      return map;
                    });
                  }}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                Filing or acknowledging saves your note. Undo removes it. Unsaved notes clear when
                you leave Review. Omit patient details and passwords.
              </p>
            </details>
            {notes.size > 0 && (
              <p role="status" className="text-xs">
                Finish or clear {notes.size} draft note(s) before group filing.
              </p>
            )}
            {repeat && (
              <p className="text-xs text-muted-foreground" role="note">
                A later run of the same test passed on {repeat.date} at {repeat.time.slice(0, 5)}.
                The printed NOT OK still needs your check.
              </p>
            )}
            <div aria-label="Review guidance" className="rounded-md bg-muted/50 p-3 text-sm">
              <p>
                <strong>What to check</strong> · {reviewAction(current)}
              </p>
              <ul className="mt-1 list-inside list-disc">
                {current.printedSections
                  ?.filter((s) => s.status === "NOT OK" || s.status === "Aborted")
                  .map((s, i) => (
                    <li key={"section" + i}>
                      Page {s.page} · {s.label} · {s.status}
                    </li>
                  ))}
                {current.measurements.filter(isOutOfLimit).map((m, i) => (
                  <li key={i}>
                    Page {m.page} ·{" "}
                    {METRICS.find((item) => item.id === m.metric)?.label ?? m.metric} {m.context}{" "}
                    {m.tube ? " · Tube " + m.tube : ""} · {m.value} {m.unit} outside {m.lower} to{" "}
                    {m.upper} {m.unit}
                  </li>
                ))}
              </ul>
              {current.extractionIncomplete && (
                <p className="font-medium">
                  Some details could not be read. Check the original PDF for missing values.
                </p>
              )}
              <p className="mt-1 text-xs">
                If you are unsure, leave this item in Review. Filing or acknowledging it does not
                certify the scanner.
              </p>
            </div>
          </section>
          <ReportPreview
            key={current.id}
            report={current}
            initialView={
              strongestPrintedStatus(current) === "Aborted" ||
              current.printedStatus === "Not available" ||
              !current.printedStatus
                ? "pdf"
                : "readings"
            }
          />
        </div>
      </div>
      <Dialog
        open={Boolean(batch)}
        onOpenChange={(open) => {
          if (!open && !filingBusy) setBatch(undefined);
        }}
      >
        {batch && (
          <DialogContent>
            <DialogTitle>File {batch.ids.length} matching reports</DialogTitle>
            <DialogDescription>
              These reports share a scanner, software version, printed tests, and measurement
              layout. Confirm their filing category.
            </DialogDescription>
            <p className="text-sm font-medium">{batch.tests.join(" · ")}</p>
            <ul className="max-h-40 space-y-1 overflow-auto rounded-md border p-3 text-sm">
              {batch.names.map((name, index) => (
                <li key={batch.ids[index]} className="break-all">
                  {name}
                </li>
              ))}
            </ul>
            <label className="grid gap-1 text-sm font-medium">
              File as
              <select
                value={batchType}
                disabled={filingBusy}
                className="h-10 rounded-md border bg-card px-3"
                onChange={(event) => setBatchType(event.target.value as ReportType | "")}
              >
                <option value="">Choose a category</option>
                {CHOICES.map(({ type }) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </label>
            <DialogFooter>
              <Button variant="outline" disabled={filingBusy} onClick={() => setBatch(undefined)}>
                Cancel
              </Button>
              <Button disabled={!batchType || filingBusy} onClick={() => void confirmBatch()}>
                {filingBusy ? "Updating QA Library…" : `File ${batch.ids.length} reports`}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <FilingHistory />
    </div>
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="ml-auto rounded border bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
      {children}
    </kbd>
  );
}
