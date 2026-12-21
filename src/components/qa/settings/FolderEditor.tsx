import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useConnection } from "@/components/qa/LiveLog";
import { Pill } from "@/components/qa/ui";
import { Button } from "@/components/ui/button";
import { folderCheck } from "@/lib/qa-logger";
import { hasFolderPath, kindOf, type FolderKind, type Source } from "@/lib/qa-settings";
import { loginKey, passwordKey } from "./connection";
import { inp } from "./styles";
import type { SettingsEditor } from "./useSettingsEditor";

const KIND_LABEL: Record<FolderKind, string> = { local: "Local / Desktop", network: "Network" };
const KIND_HINT: Record<FolderKind, string> = {
  local: "A folder on this computer — no login needed.",
  network:
    "A shared folder on the hospital network — uses Windows access, with an optional share login.",
};

/** One scanner folder: its path, type, login and connection state. */
export function FolderEditor({
  editor,
  source: s,
  opened,
  unitName,
}: {
  editor: SettingsEditor;
  source: Source;
  opened: boolean;
  unitName: string;
}) {
  const {
    qa,
    draft,
    cfg,
    setup,
    isDesktop,
    testing,
    set,
    setSrc,
    setKind,
    outcome,
    pw,
    setPw,
    saved,
    sourceCommitted,
    testConnection,
    approveLogin,
    save,
  } = editor;
  const [editing, setEditing] = useState(!sourceCommitted(s) || !hasFolderPath(s));
  const [accessChoice, setAccessChoice] = useState<"local" | "network" | "mapped">();
  const conn = useConnection();
  const i = cfg.sources.indexOf(s);
  const kind = kindOf(s);
  const mapped =
    kind === "network" &&
    (accessChoice === "mapped" ||
      (!accessChoice && !s.user?.trim() && /^[a-z]:[\\/]/i.test(s.path.trim())));
  const check = folderCheck(conn, s);
  const configured = hasFolderPath(s);
  const key = loginKey(s);
  const login = saved[key];
  const secretKey = passwordKey(s);
  return (
    <div
      data-source-id={s.id}
      className="grid items-end gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:col-span-3">
        <div className="min-w-0">
          <p className="break-all font-mono text-sm">{s.path || "Choose a folder"}</p>
          <p
            className={`text-xs font-medium ${s.enabled === false ? "text-muted-foreground" : check?.ok || opened ? "text-ok" : check?.ok === false ? "text-destructive" : "text-warn"}`}
          >
            {mapped ? "Mapped Windows drive" : KIND_LABEL[kind]} ·{" "}
            {s.enabled === false
              ? "Disabled"
              : check?.ok
                ? "Connected"
                : check?.ok === false
                  ? "Offline — check drive, network or access"
                  : opened
                    ? "Opened"
                    : "Not checked"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Close folder editor" : "Edit folder"}
          </Button>
          {isDesktop &&
            sourceCommitted(s) &&
            configured &&
            s.enabled !== false &&
            !check?.ok &&
            !opened &&
            !editing && (
              <Button
                variant="outline"
                disabled={testing !== undefined}
                onClick={() => void testConnection(s, i)}
              >
                Retry folder
              </Button>
            )}
        </div>
      </div>
      {outcome(s) && (
        <p role={outcome(s)!.failed ? "alert" : "status"} className="text-sm sm:col-span-3">
          {outcome(s)!.message}
        </p>
      )}
      <div hidden={!editing} className="grid gap-3 sm:col-span-3">
        <Button variant="outline" onClick={() => setSrc(i, { enabled: s.enabled === false })}>
          {s.enabled === false ? "Enable folder" : "Disable folder"}
        </Button>

        <Button
          variant="outline"
          size="icon"
          className="size-11"
          aria-label={`Disconnect folder for ${unitName}`}
          onClick={() => set({ sources: cfg.sources.filter((_, j) => j !== i) })}
        >
          <Trash2 />
          <span className="sr-only">Disconnect folder</span>
        </Button>
        <label className="text-sm sm:col-span-3">
          Folder path
          <input
            className={`${inp} mt-1 font-mono`}
            value={s.path}
            onChange={(e) => setSrc(i, { path: e.target.value })}
            placeholder={
              kind === "local"
                ? String.raw`C:\Users\you\Desktop\QA or E:\EXCITE-ED`
                : String.raw`\\server\share`
            }
          />
        </label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
          {isDesktop ? (
            <>
              <Button variant="outline" onClick={() => void setup.choose(s.id!)}>
                Choose existing folder for {unitName}
              </Button>
              {setup.chosen.includes(s.id!) && (
                <span className="text-xs">Explicit folder selection pending Save</span>
              )}
            </>
          ) : (
            <span className="text-xs">
              Folder label only; use Folders to request browser access.
            </span>
          )}
          <span className="text-sm text-muted-foreground">Folder type</span>
          <div
            role="group"
            aria-label={`Folder type for ${s.name}`}
            className="inline-flex rounded-md border p-0.5"
          >
            {(["local", "network"] as FolderKind[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k && !mapped}
                onClick={() => {
                  setAccessChoice(k);
                  setKind(i, k);
                }}
                className={`rounded px-3 py-1.5 text-sm font-medium ${kind === k && !mapped ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
          <Button
            size="sm"
            variant="outline"
            aria-pressed={mapped}
            onClick={() => {
              setAccessChoice("mapped");
              setPw((current) => ({ ...current, [secretKey]: "" }));
              setKind(i, "network");
            }}
          >
            Mapped Windows drive
          </Button>
          <span className="text-xs text-muted-foreground">
            Enter C:\ for local, Z:\ for a mapped drive, or \\server\share for network access.{" "}
            {KIND_HINT[kind]}
          </span>
          {s.enabled === false ? (
            <Pill tone="muted">Disabled</Pill>
          ) : check?.ok === false ? (
            <Pill tone="bad">Last check failed</Pill>
          ) : check?.ok ? (
            <Pill tone="ok">Folder reachable</Pill>
          ) : opened ? (
            <Pill tone="ok">Folder opened</Pill>
          ) : (
            <Pill tone="muted">{configured ? "Awaiting check" : "Folder not set"}</Pill>
          )}
          {check?.successfulAt && (
            <time className="text-xs text-muted-foreground" dateTime={check.successfulAt}>
              Last successful check{" "}
              {new Date(check.successfulAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          )}
        </div>
        {kind === "network" && !mapped && (
          <div className="grid gap-2 sm:col-span-3 sm:grid-cols-2">
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Optional: leave the account blank to use existing Windows access. An entered account
              requires its approved saved login. For a mapped drive, use its Windows connection;
              clear this account or enter the UNC share to use different credentials.
            </p>
            <label className="text-sm">
              Username
              <input
                className={`${inp} mt-1`}
                placeholder={String.raw`HOSPITAL\username`}
                autoComplete="off"
                value={s.user ?? ""}
                onChange={(e) => setSrc(i, { user: e.target.value })}
              />
            </label>
            <label className="text-sm">
              Password
              <input
                type="password"
                className={`${inp} mt-1`}
                autoComplete="new-password"
                disabled={!isDesktop}
                placeholder={
                  !isDesktop
                    ? "Only in the desktop program"
                    : login === "saved"
                      ? "Saved for this share"
                      : "Network password"
                }
                value={pw[secretKey] ?? ""}
                onChange={(e) => setPw((o) => ({ ...o, [secretKey]: e.target.value }))}
              />
            </label>
            <details className="sm:col-span-2">
              <summary>Saved login options</summary>
              {!sourceCommitted(s) && (
                <p className="text-sm">
                  Save scanner settings before testing or changing this folder's login.
                </p>
              )}
              {login === "legacy" && (
                <div className="space-y-2 text-sm sm:col-span-2">
                  <p>
                    Approve {s.user ? <strong>{s.user}</strong> : "your Windows account"} for{" "}
                    <span className="break-all font-mono">{s.path.trim()}</span>.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!sourceCommitted(s)}
                    onClick={() => void approveLogin(s)}
                  >
                    Use saved login for this share
                  </Button>
                </div>
              )}
              {login === "required" && (
                <p className="text-sm">
                  Enter a login and use Connect &amp; Save, or approve an existing login here.
                </p>
              )}
            </details>
          </div>
        )}
        {mapped && (
          <p className="text-xs text-muted-foreground">
            Enter a mapped drive path such as Z:\QA to use its existing Windows connection. No
            password is submitted.{" "}
            {s.user
              ? "A configured account is retained; choose Network to clear it explicitly or enter its UNC share before connecting."
              : ""}
          </p>
        )}
        {isDesktop && (
          <Button
            disabled={
              !qa.settingsReady ||
              qa.reloadRequired ||
              draft.conflict ||
              !configured ||
              (mapped && !/^[a-z]:[\\/]/i.test(s.path.trim())) ||
              s.enabled === false
            }
            onClick={() => void save(s.id)}
          >
            Connect &amp; Save
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          Disable or disconnect takes effect on Save. Reports and history are retained. Windows
          drive mappings are never removed.
        </p>
      </div>
    </div>
  );
}
