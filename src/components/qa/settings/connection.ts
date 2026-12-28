import { kindOf, type Source } from "@/lib/qa-settings";
import type { FolderDiagnostic } from "@/lib/qa-desktop";

export const loginKey = (source: Source) =>
  JSON.stringify([source.name, source.path, source.user ?? "", kindOf(source)]);

export const passwordKey = (source: Source) => source.id ?? loginKey(source);
export const connectionKey = (source: Source) =>
  JSON.stringify([
    source.id,
    source.unitId,
    source.bindingRevision,
    source.path.trim(),
    kindOf(source),
    source.user ?? "",
  ]);
export function connectionReason(diagnostic?: FolderDiagnostic) {
  const reasons: Record<string, string> = {
    "guest-blocked":
      "Windows blocked guest access. Ask IT to verify the share accepts your named account. Keep guest access disabled.",
    "network-login-unknown":
      "Windows sign-in could not be classified. Check Windows access or update the saved login before retrying.",
    "network-login-failed":
      "Windows could not sign in. Update the saved account or password before retrying.",
    "network-login-approval": "Approve the existing login or enter a login for this share.",
    "credential-conflict":
      "Windows already has a connection using a different account. No connections were removed.",
    "folder-access-denied": "Access to the folder was denied.",
    "folder-not-found":
      "The folder or drive could not be found. Check the path, drive connection and network.",
    "folder-unavailable": "The folder could not be opened.",
    "source-unsafe": "The folder identity or containment could not be verified.",
    "folder-limit": "The folder exceeds the supported reading limits.",
  };
  if (diagnostic?.code === "folder-unavailable" && diagnostic.nativeCode === -4094)
    return "The system could not open this folder (system error -4094). Check the folder in File Explorer. The exact cause is unknown.";
  if (diagnostic?.nativeCode === 1222 || diagnostic?.nativeCode === 1201)
    return (
      "Windows reports a disconnected network or drive. The scanner will retry when available. You can also choose Retry folder and scan (Windows error " +
      diagnostic.nativeCode +
      ")."
    );
  if (diagnostic?.nativeCode === 53)
    return "Windows cannot reach the server. Check the server name or IP and network access (Windows error 53).";
  if (diagnostic?.nativeCode === 67)
    return "Windows cannot find this share. Check the shared folder name (Windows error 67).";
  if (diagnostic?.nativeCode === 86)
    return "Windows rejected the login (Windows error 86). Check the saved account or restore Windows access, then choose Retry folder and scan.";
  if (diagnostic?.nativeCode === 1909)
    return "Windows reports this account is locked. Contact IT before retrying (Windows error 1909).";
  if (
    diagnostic?.code === "credential-conflict" &&
    diagnostic.nativeCode &&
    diagnostic.nativeCode !== 1219
  )
    return `Drive busy or reserved. Close open files and check the mapping in Windows (Windows error ${diagnostic.nativeCode}).`;
  const reason =
    diagnostic && Object.hasOwn(reasons, diagnostic.code)
      ? reasons[diagnostic.code]!
      : "The connection could not be verified.";
  const code = diagnostic?.nativeCode;
  return (
    reason +
    (typeof code === "number" && Number.isSafeInteger(code) && Math.abs(code) <= 2147483647
      ? ` (${code >= 0 ? "Windows error" : "System error"} ${code})`
      : "")
  );
}
export function thrownConnectionReason(error: unknown) {
  if (
    error instanceof Error &&
    /^(Source (binding|folder) changed; operation discarded|Settings changed during binding validation|Physical scanner is unavailable)$/.test(
      error.message,
    )
  )
    return "Scanner settings changed; save the current folder binding before connecting again.";
  return "The connection check could not be completed. Settings and Windows access may need checking.";
}

export const folderRetryEvent = "ctqa:retry-folder";
export function retryFolder(id: string) {
  window.dispatchEvent(new CustomEvent(folderRetryEvent, { detail: id }));
}
export const scannerRefreshEvent = "ctqa:refresh-scanner";
export function requestScannerRefresh(unitId: string) {
  window.dispatchEvent(new CustomEvent(scannerRefreshEvent, { detail: unitId }));
}
export const reconnectEvent = "ctqa:reconnect";

export function requestFolderRefresh() {
  window.dispatchEvent(new Event(reconnectEvent));
}
