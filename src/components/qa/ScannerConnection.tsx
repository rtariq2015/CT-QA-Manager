import { folderCheck, type Connection } from "@/lib/qa-logger";
import { folderMatches, type ConfiguredScanner } from "@/lib/qa-settings";
const validTime = (value: string | undefined) =>
  Boolean(value && Number.isFinite(Date.parse(value)));
/** Folder access evidence is independent of printed QA results. */
export function scannerConnection(
  group: ConfiguredScanner,
  connection: Connection,
  paused: boolean,
): {
  state: "disabled" | "paused" | "unchecked" | "failed" | "reachable";
  label: string;
  at?: string | undefined;
} {
  if (paused) return { state: "paused" as const, label: "Folder access paused" };
  if (group.retired) return { state: "unchecked" as const, label: "Retired scanner" };
  if (!group.folders.length)
    return { state: "unchecked" as const, label: "No intake folder selected" };
  const active = group.folders.filter((source) => source.enabled !== false);
  if (!active.length) return { state: "disabled", label: "All folders disabled" };
  const checks = active.map((source) => {
    const check = folderCheck(connection, source);
    if (check?.ok !== undefined && validTime(check.at)) return { ok: check.ok, at: check.at };
    const opened = connection.opened.find(
      (item) => folderMatches(source, item) && validTime(item.at),
    );
    return opened ? { ok: true, at: opened.at } : { ok: undefined, at: undefined };
  });
  const at = checks
    .map((check) => check.at)
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1);
  if (checks.some((check) => check.ok === false))
    return { state: "failed" as const, label: "A folder check failed", at };
  if (checks.every((check) => check.ok === true))
    return { state: "reachable" as const, label: "All folder checks succeeded", at };
  return { state: "unchecked" as const, label: "Folder checks pending", at };
}
