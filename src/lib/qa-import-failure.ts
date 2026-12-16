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
  at: string;
  archived: boolean;
  original?: File;
}

export const failureLabels: Record<PdfFailureCode, string> = {
  "inbox-recovery":
    "Damaged or incomplete Inbox storage needs recovery; original artifacts were retained",
  "source-unsafe":
    "The source file could not be verified inside its assigned folder; it was not imported",
  "archive-integrity":
    "The existing archive copy could not be verified; source and saved files were preserved",
  "empty-pdf": "The PDF is empty",
  "scanner-unrecognized": "Scanner identity could not be matched",
  "invalid-report-date": "Printed report date or time could not be read",
  "pdf-password-required": "The PDF requires a password",
  "invalid-pdf": "The file could not be opened as a PDF",
  "pdf-read-failed": "The PDF could not be read",
};
