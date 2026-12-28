import { parseFilings } from "./qa-settings-transaction";
import type { ReportType } from "./qa-data";
import { parseBackupSettings, type Config } from "./qa-settings";

export interface QaBackup {
  kind: "ctqa-backup";
  version: 1 | 2;
  createdAt: string;
  filings: Record<string, ReportType>;
  settings: Config | null;
}
const TYPES: ReportType[] = ["Daily", "Monthly", "Other"];

export function makeBackup(
  filings: Record<string, ReportType>,
  settings: Config | null,
  createdAt = new Date().toISOString(),
): QaBackup {
  return {
    kind: "ctqa-backup",
    version: 2,
    createdAt,
    filings: parseFilings(JSON.stringify(filings)),
    settings: settings ? parseBackupSettings(settings) : null,
  };
}

// JSON.parse keeps only the last value of repeated keys. Scan the already
// syntax-checked JSON before accepting a backup, including escaped key aliases.
function rejectDuplicateKeys(text: string) {
  const scopes: Set<string>[] = [];
  for (const [token] of text.matchAll(/[{}]|"(?:[^"\\]|\\.)*"\s*:?/g)) {
    if (token === "{") scopes.push(new Set());
    else if (token === "}") scopes.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      const keys = scopes.at(-1)!;
      if (keys.has(key)) throw new Error("Duplicate backup field or filing ID. Nothing restored.");
      keys.add(key);
    }
  }
}

/** Returns a valid backup or throws a readable reason; never partially accepts a file. */
export function parseBackup(text: string): QaBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file is not a CT QA backup.");
  }
  rejectDuplicateKeys(text);
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("This file is not a CT QA backup.");
  if (
    Object.keys(data).some(
      (key) => !["kind", "version", "createdAt", "filings", "settings"].includes(key),
    )
  )
    throw new Error("Unknown backup field; nothing restored.");
  const b = data as Partial<QaBackup>;
  if (!b || b.kind !== "ctqa-backup" || (b.version !== 1 && b.version !== 2))
    throw new Error("This file is not a CT QA backup.");
  if (!b.filings || typeof b.filings !== "object" || Array.isArray(b.filings))
    throw new Error("The backup has no filing decisions.");
  for (const [id, t] of Object.entries(b.filings)) {
    if (typeof id !== "string" || !TYPES.includes(t as ReportType))
      throw new Error("The backup contains an unknown filing type.");
  }
  // Backup versions 1/2 share the metadata envelope; settings carry their own
  // discriminator. Validate it independently so legacy envelopes keep all IDs.
  const settings = b.settings == null ? null : parseBackupSettings(b.settings);
  return {
    kind: "ctqa-backup",
    version: 2,
    createdAt: String(b.createdAt ?? ""),
    filings: parseFilings(JSON.stringify(b.filings)),
    settings,
  };
}
