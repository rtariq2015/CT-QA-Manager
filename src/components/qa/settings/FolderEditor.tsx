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
  network: "A shared folder on the hospital network — needs a login.",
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
    saveNetworkLogin,
    approveLogin,
    save,
  } = editor;
  const conn = useConnection();
  const i = cfg.sources.indexOf(s);
  const kind = kindOf(s);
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
          <span className="text-xs">Folder label only; use Folders to request browser access.</span>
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
              aria-pressed={kind === k}
              onClick={() => setKind(i, k)}
              className={`rounded px-3 py-1.5 text-sm font-medium ${kind === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">{KIND_HINT[kind]}</span>
        {isDesktop && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={
              !qa.settingsReady ||
              !sourceCommitted(s) ||
              !configured ||
              testing !== undefined ||
              (kind === "network" && Boolean(pw[secretKey]))
            }
            onClick={() => void testConnection(s, i)}
          >
            {testing === i ? "Testing…" : "Test connection"}
          </Button>
        )}
        {check?.ok === false ? (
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
      {outcome(s) && (
        <p role={outcome(s)!.failed ? "alert" : "status"} className="text-sm sm:col-span-3">
          {outcome(s)!.message}
        </p>
      )}
      {kind === "network" && (
        <div className="grid gap-2 sm:col-span-3 sm:grid-cols-2">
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
            <Button
              type="button"
              variant="outline"
              disabled={!isDesktop || !sourceCommitted(s) || !pw[secretKey]}
              onClick={() => void saveNetworkLogin(s)}
            >
              Save network login
            </Button>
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
                Enter a login and use Save &amp; connect, or approve an existing login here.
              </p>
            )}
          </details>
        </div>
      )}
      {isDesktop && (
        <Button
          disabled={!qa.settingsReady || qa.reloadRequired || draft.conflict || !configured}
          onClick={() => void save(s.id)}
        >
          Save &amp; connect
        </Button>
      )}
    </div>
  );
}
