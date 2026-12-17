import type { PdfFailureCode } from "./qa-read-error";

export interface FailedImport {
  inboxToken?: string;
  recovery?: {
    token: string;
    reason:
      | "root-unavailable"
      | "metadata-unreadable"
      | "pdf-unavailable"
      | "pdf-inconsistent"
      | "orphan-artifact"
      | "acknowledgement-unreadable";
    artifacts: number;
    canAcknowledge: boolean;
  };
  binding?: import("./qa-identity").ImportBinding;
  id: string;
  fileName: string;
  code: PdfFailureCode;
  /** Why an existing saved copy was refused; a key of `archiveReasons`. */
  reason?: string;
  at: string;
  archived: boolean;
  original?: File;
}

export const failureLabels: Record<PdfFailureCode, string> = {
  "inbox-recovery":
    "Damaged or incomplete Inbox storage needs recovery; original artifacts were retained",
  "source-unsafe":
    "The source file could not be verified inside its assigned folder; it was not imported",
  "wrong-scanner": "This report is from a different scanner model than its folder",
  "archive-integrity":
    "The existing archive copy could not be verified; source and saved files were preserved",
  "empty-pdf": "The PDF is empty",
  "scanner-unrecognized": "Scanner identity could not be matched",
  "invalid-report-date": "Printed report date or time could not be read",
  "pdf-password-required": "The PDF requires a password",
  "invalid-pdf": "The file could not be opened as a PDF",
  "pdf-read-failed": "The PDF could not be read",
};

/** Plain explanation and next step for each refusal made when a PDF or its saved copy is checked. */
export const archiveReasons: Record<string, string> = {
  "scanner-unconfirmed":
    "This scanner's model has not been confirmed. Confirm it in Settings, then scan again.",
  "another-scanner":
    "The saved report belongs to a different scanner than this folder. Check the folder in Settings, or assign the saved report to its scanner in Reports.",
  "source-differs":
    "The original PDF is not the same as the saved copy. Both were kept; open them to see which is right.",
  "archive-unavailable": "The saved copy is missing from the QA Library.",
  "archive-content-unverified": "The saved copy has changed since it was saved.",
  "archive-digest-unavailable":
    "The saved record has no fingerprint to compare the saved copy against.",
  "printed-drive": "It was printed by a SOMATOM Drive.",
  "printed-flash": "It was printed by a SOMATOM Definition Flash.",
  "printed-edge": "It was printed by a SOMATOM Definition Edge.",
  "printed-xcite": "It was printed by a SOMATOM X.cite.",
  "source-binding-unverified": "The saved report is not linked to this scanner folder.",
};
