import { useState } from "react";
import { Button } from "@/components/ui/button";

const topics = [
  [
    "A folder will not connect",
    "Open the saved folder in Windows File Explorer. If it does not open, confirm the path and access with your IT team.",
    "Check the scanner name and model in Settings. For a drive letter already connected in Windows, choose Mapped Windows drive. For a shared folder, choose Network.",
    "If a drive needs a separate scanner account, use Network with the full shared folder path and approved login. Choose Remember password on this computer and Connect & Save. A drive letter alone uses Windows access.",
    "For a saved folder, select Retry folder and scan. After an edit, select Connect & Save. Startup and Connect All try to restore disconnected scanner drives remembered by Windows. A missing mapping or a different login may need IT support.",
  ],
  [
    "New reports are missing",
    "Check the scanner tab, report date and filters. Confirm the new PDF is inside the scanner’s input folder.",
    "Choose Folders → Refresh now and wait for the scan to finish. For automatic scans, set Settings → General → Check folders to Every 5 min and save. Keep the program open.",
    "Check Review → Import issues and Log → Problems only. If you see a duplicate, look for the existing report in Reports.",
  ],
  [
    "My USB drive moved",
    "Find the USB drive in File Explorer. Start the program from that drive and keep it connected.",
    "For a local input folder on the same drive, select it again under the existing scanner. Choose Connect & Save and look for Follows program drive.",
    "Run Folders → Refresh now. Confirm the latest report under the correct scanner before ejecting the drive.",
  ],
  [
    "The program says the library is busy",
    "If another window is scanning, let it finish. Keep the drive connected.",
    "Close all CT QA Manager windows normally. Wait for the program to finish closing, then open one copy.",
    "If the error returns, keep QA State and QA Library intact. Record the error code and ask for support.",
  ],
  [
    "A ZIP is missing PDFs",
    "Open the ZIP inventory. Check which PDFs were omitted and read the reason for each one.",
    "Confirm the original folder is reachable. Wait for scanning to finish and check Review → Import issues.",
    "Try the export again. Check the verified PDF count and open the downloaded inventory before sharing.",
  ],
] as const;

export function TroubleshootingGuide() {
  const [topic, setTopic] = useState(0);
  const [step, setStep] = useState(0);
  const current = topics[topic]!;
  return (
    <section className="mb-4 space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">What needs fixing?</h2>
      <select
        aria-label="Choose a problem"
        className="h-10 w-full rounded-md border bg-background px-3 text-sm"
        value={topic}
        onChange={(e) => {
          setTopic(Number(e.target.value));
          setStep(0);
        }}
      >
        {topics.map(([label], i) => (
          <option key={label} value={i}>
            {label}
          </option>
        ))}
      </select>
      <div aria-live="polite" className="rounded-md bg-muted/50 p-3 text-sm">
        <strong>Step {step + 1} of 3</strong>
        <p className="mt-1">{current[step + 1]}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>
          Back
        </Button>
        {step < 2 ? (
          <Button onClick={() => setStep(step + 1)}>Next step</Button>
        ) : (
          <Button variant="outline" onClick={() => setStep(0)}>
            Start over
          </Button>
        )}
      </div>
      {step === 2 && (
        <p className="text-sm">
          Still stuck? Download the problem report below for your support team. Keep passwords
          private.
        </p>
      )}
    </section>
  );
}
