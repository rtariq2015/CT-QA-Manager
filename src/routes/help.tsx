import { createFileRoute, Link } from "@tanstack/react-router";
import { METRICS } from "@/lib/qa-data";
import { PageHeader } from "@/components/qa/ui";

export const Route = createFileRoute("/help")({
  head: () => ({
    meta: [
      { title: "Help & Siemens QA guide — CT QA Manager" },
      {
        name: "description",
        content:
          "Plain-language guide to Siemens SOMATOM daily and monthly QA tests and how the companion files reports.",
      },
      { property: "og:title", content: "Help & Siemens QA guide — CT QA Manager" },
      {
        property: "og:description",
        content: "What each Siemens CT QA test checks and how reports are filed.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Help,
});

const FAQ: [string, string][] = [
  [
    "What does “Filed as Daily/Monthly/Other” mean?",
    "It only says where a report is stored. It is not a clinical sign-off. A printed NOT OK always stays visible after filing.",
  ],
  [
    "How is Daily vs Monthly decided?",
    "From the words printed inside the PDF (Quality Daily, IEC Constancy, test list), never the file name or folder. Review shows reports that need a filing decision.",
  ],
  [
    "Why is “Monthly” set by the department?",
    "Monthly combines routine tests found in this scanner’s Monthly PDFs through today. The due day in Settings is a reminder. Use your department’s approved QA procedure to check which tests apply to this scanner.",
  ],
  [
    "Does 7 of 8 mean the scanner failed?",
    "It means the app found results for seven checklist items. A flagged result can count as recorded. Look for additional PDFs in Reports, check Review and compare the missing test with the original summaries. A reference run alone does not fill a routine test. Ask your medical physicist about any unresolved gap.",
  ],
  [
    "What does daily coverage tell me?",
    "It counts scheduled days with a filed Daily report. Check the original water, noise and uniformity results and complete the separate visual, artifact and safety checks in your site’s procedure. A report count alone cannot establish readiness for use.",
  ],
  [
    "One month, several PDFs?",
    "Yes. Monthly tests can be spread over several PDFs. The Monthly page combines them per scanner.",
  ],
  [
    "Which folder type should I choose on Windows?",
    "Choose Local / Desktop for this computer or a USB stick. Choose Mapped Windows drive for a network drive with a letter in File Explorer. Choose Network for a shared path such as \\\\server\\share.",
  ],
  [
    "What if a network drive disconnects after every restart?",
    "Choose Retry folder and scan. If the drive keeps disconnecting, open Edit folder → Find shared path. Confirm the location, choose Use shared path, then enter your approved account if needed. Choose Remember password on this computer only if permitted, then Connect & Save. The app can now use that folder without the drive letter.",
  ],
  [
    "Why can I see saved reports when a folder is offline?",
    "The Windows app keeps saved PDFs with the program. To read new reports, reconnect the drive or use Edit folder in Settings to update its path, then choose Connect & Save.",
  ],
  [
    "Are reports uploaded anywhere?",
    "The app reads PDFs on this computer. The Windows app keeps a copy in the QA Library next to the program.",
  ],
];

function Help() {
  const daily = METRICS.filter((m) => m.frequency === "Daily");
  const monthly = METRICS.filter((m) => m.frequency === "Monthly");
  return (
    <div className="qa-page qa-guide">
      <PageHeader title="Help & guide" />
      <section className="mb-6 rounded-lg border bg-card p-5">
        <h2 className="mb-2 text-lg font-semibold">Common tasks</h2>
        <ul className="grid gap-3 text-base">
          <li>
            <Link to="/folders" className="text-primary underline">
              Import QA PDFs
            </Link>{" "}
            from a local scanner folder.
          </li>
          <li>
            <Link to="/review" search={{ lane: "exceptions" }} className="text-primary underline">
              Review QA exceptions
            </Link>{" "}
            and open the original PDF.
          </li>
          <li>
            <Link to="/settings" className="text-primary underline">
              Test a scanner connection
            </Link>{" "}
            or check its last successful scan in Settings.
          </li>
          <li>
            <Link to="/exports" className="text-primary underline">
              Export reports
            </Link>{" "}
            for a scanner, month, or report type.
          </li>
        </ul>
      </section>
      <section className="rounded-lg border bg-card p-5">
        <h2 className="mb-3 text-lg font-semibold">Common questions</h2>
        {FAQ.map(([q, a]) => (
          <details key={q} className="border-t py-3 first-of-type:border-t-0">
            <summary className="cursor-pointer font-medium">{q}</summary>
            <p className="mt-2 text-muted-foreground">{a}</p>
          </details>
        ))}
      </section>
      <section>
        <h2 className="mb-3 text-lg font-semibold">Test reference</h2>
        {[
          ["Daily tests", daily],
          ["Monthly / constancy tests", monthly],
        ].map(([title, list]) => (
          <details key={title as string} className="mb-3 rounded-xl border bg-card p-4">
            <summary className="cursor-pointer text-base font-semibold text-primary">
              {title as string} · definitions
            </summary>
            <dl className="divide-y">
              {(list as typeof METRICS).map((m) => (
                <div key={m.id} className="grid gap-1 py-2.5 sm:grid-cols-[minmax(9rem,40%)_1fr]">
                  <dt className="font-medium">
                    {m.label}{" "}
                    <span className="font-mono text-sm text-muted-foreground">{m.unit}</span>
                  </dt>
                  <dd className="text-muted-foreground">{m.note}</dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
      </section>
    </div>
  );
}
