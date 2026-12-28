import { useId, useState } from "react";
import { Trash2 } from "lucide-react";
import { useConnection } from "@/components/qa/LiveLog";
import { Button } from "@/components/ui/button";
import { desktop } from "@/lib/qa-desktop";
import { folderCheck } from "@/lib/qa-logger";
import { hasFolderPath, kindOf, type FolderKind, type Source } from "@/lib/qa-settings";
import { connectionKey, connectionReason, retryFolder, loginKey, passwordKey } from "./connection";
import { inp } from "./styles";
import type { SettingsEditor } from "./useSettingsEditor";

const methods = ["local", "mapped", "network"] as const;
type Method = FolderKind | "mapped";
const access: Record<Method, { label: string; example: string; hint: string }> = {
  local: {
    label: "Local / Desktop",
    example: String.raw`C:\QA`,
    hint: "Choose a folder on this computer or a USB drive.",
  },
  mapped: {
    label: "Mapped Windows drive",
    example: String.raw`Z:\QA`,
    hint: "Use the drive letter in File Explorer. Windows handles sign-in. No password is submitted.",
  },
  network: {
    label: "Network",
    example: String.raw`\\server\share\QA`,
    hint: "Enter the shared folder path. Leave the account blank to use your Windows access.",
  },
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
  const [accessChoice, setAccessChoice] = useState<Method>();
  const hintId = useId();
  const conn = useConnection();
  const i = cfg.sources.indexOf(s);
  const kind = kindOf(s);
  const mapped =
    kind === "network" &&
    (accessChoice === "mapped" ||
      (!accessChoice && !s.user?.trim() && /^[a-z]:[\\/]/i.test(s.path.trim())));
  const method = mapped ? "mapped" : kind;
  const { label, example, hint } = access[method];
  const check = folderCheck(conn, s);
  const lastOutcome = outcome(s);
  const result = !check || lastOutcome?.checkedAt === check.at ? lastOutcome : undefined;
  const configured = hasFolderPath(s);
  const key = loginKey(s);
  const login = saved[key];
  const secretKey = passwordKey(s);
  const [remember, setRemember] = useState(false);
  const [lookup, setLookup] = useState<{ binding: string; path?: string | null }>();
  const binding = connectionKey(s);
  const proposal = lookup?.binding === binding ? lookup : undefined;
  const findShare = desktop()?.mappedSharePath;
  const unc = /^\\\\([^\\]*)(?:\\(.*))?$/.exec(s.path.replaceAll("/", "\\"));
  const host = unc?.[1] ?? "";
  const share = unc?.[2] ?? "";
  const changePath = (path: string) => {
    if (
      host &&
      share &&
      path.split("\\").slice(0, 4).join("\\") !== s.path.split("\\").slice(0, 4).join("\\")
    ) {
      setPw((current) => ({ ...current, [secretKey]: "" }));
      setRemember(false);
    }
    setSrc(i, { path });
  };
  const invalidNetwork = method === "network" && (!host || !share.trim() || share.startsWith("\\"));
  const missingUser = method === "network" && !!pw[secretKey] && !s.user?.trim();
  return (
    <div
      data-source-id={s.id}
      className="grid items-end gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:col-span-3">
        <div className="min-w-0">
          <p className="break-all font-mono text-sm">{s.path || "Choose a folder"}</p>
          <p
            className={`text-sm font-semibold ${s.enabled === false ? "text-muted-foreground" : check?.ok === false ? "text-destructive" : check?.ok || opened ? "text-ok" : "text-warn"}`}
          >
            {s.portableFolderId ? "Follows program drive" : label} ·{" "}
            {s.enabled === false
              ? "Disabled"
              : check?.ok
                ? "Connected"
                : check?.ok === false
                  ? s.portableFolderId
                    ? "Folder unverified — choose the correct folder again"
                    : "Offline — check drive, network or access"
                  : opened
                    ? "Opened"
                    : "Not checked"}
          </p>
          {check?.ok === false && kind === "network" && s.enabled !== false && (
            <p className="mt-1 max-w-prose text-sm">
              {check.diagnostic && !result?.failed && connectionReason(check.diagnostic)}{" "}
              {mapped
                ? "Retry to reconnect the drive and scan for reports. If it keeps disconnecting, choose Edit folder → Find shared path."
                : "Verify the approved login in Edit folder. Retry scans for new reports as soon as the folder opens."}
            </p>
          )}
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
            (!opened || check?.ok === false) &&
            !editing && (
              <Button
                variant="outline"
                disabled={testing !== undefined}
                onClick={() => s.id && retryFolder(s.id)}
              >
                Retry folder and scan
              </Button>
            )}
        </div>
      </div>
      {result && (
        <p role={result.failed ? "alert" : "status"} className="text-sm sm:col-span-3">
          {result.message}
        </p>
      )}
      <div hidden={!editing} className="grid gap-3 sm:col-span-3">
        <div className="space-y-2 sm:col-span-3">
          <p className="text-sm font-medium">Folder type</p>
          <div
            role="group"
            aria-label={`Folder type for ${unitName}`}
            className="flex flex-wrap gap-1"
          >
            {methods.map((choice) => (
              <Button
                key={choice}
                type="button"
                variant={method === choice ? "default" : "outline"}
                aria-pressed={method === choice}
                onClick={() => {
                  setAccessChoice(choice);
                  if (choice === "mapped") setPw((current) => ({ ...current, [secretKey]: "" }));
                  setKind(i, choice === "mapped" ? "network" : choice);
                }}
              >
                {access[choice].label}
              </Button>
            ))}
          </div>
          <p id={hintId} className="text-sm text-muted-foreground">
            {isDesktop ? hint : "Use Folders to grant browser access for this session."}
            {mapped &&
              s.user &&
              " A configured account is retained. Choose Network to clear it or enter its share path."}
          </p>
        </div>
        {mapped &&
          findShare &&
          sourceCommitted(s) &&
          s.enabled !== false &&
          !s.user?.trim() &&
          /^[a-z]:[\\/]/i.test(s.path.trim()) && (
            <div className="space-y-2 sm:col-span-3">
              <Button
                type="button"
                variant="outline"
                disabled={!!proposal && proposal.path === undefined}
                onClick={async () => {
                  setLookup({ binding });
                  const path = await findShare(s).catch(() => null);
                  setLookup((current) =>
                    current?.binding === binding ? { binding, path } : current,
                  );
                }}
              >
                {proposal && proposal.path === undefined ? "Checking drive…" : "Find shared path"}
              </Button>
              {proposal?.path === null && (
                <p role="status" className="text-sm">
                  Windows couldn’t confirm this drive’s location. Choose Network and enter the
                  shared path provided by IT, or try again when the drive is connected.
                </p>
              )}
              {proposal?.path && (
                <div className="space-y-2 text-sm">
                  <p role="status" className="break-all font-mono">
                    {proposal.path}
                  </p>
                  <p>
                    Check that this is the scanner’s folder. Use this path to bypass the drive
                    letter. Enter the approved login if needed, then choose Connect &amp; Save.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      if (!proposal.path) return;
                      setPw((current) => ({ ...current, [secretKey]: "" }));
                      setRemember(false);
                      setAccessChoice("network");
                      setSrc(i, {
                        path: proposal.path,
                        kind: "network",
                        kindMode: "manual",
                        user: "",
                      });
                      setLookup(undefined);
                    }}
                  >
                    Use shared path
                  </Button>
                </div>
              )}
            </div>
          )}
        {method === "network" && (
          <div className="grid gap-2 sm:grid-cols-2 sm:col-span-3">
            <label className="text-sm">
              Server name or IP address
              <input
                className={inp}
                value={host}
                placeholder="192.0.2.10"
                onChange={(e) =>
                  changePath("\\\\" + e.target.value.trim().replace(/[\\/]/g, "") + "\\" + share)
                }
              />
            </label>
            <label className="text-sm">
              Shared folder and optional subfolder
              <input
                className={inp}
                value={share}
                placeholder={"QA\\Daily"}
                onChange={(e) =>
                  changePath(
                    "\\\\" + host + "\\" + e.target.value.replaceAll("/", "\\").replace(/^\\+/, ""),
                  )
                }
              />
            </label>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Enter both fields above or paste the full path below.
            </p>
          </div>
        )}
        <label className="text-sm sm:col-span-3">
          Folder path
          <input
            className={`${inp} mt-1 font-mono`}
            value={s.path}
            onChange={(e) => changePath(e.target.value)}
            placeholder={example}
            aria-describedby={hintId}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
          {isDesktop && (
            <>
              <Button variant="outline" onClick={() => void setup.choose(s.id!)}>
                Choose existing folder for {unitName}
              </Button>
              {setup.chosen.includes(s.id!) && (
                <span className="text-xs">Explicit folder selection pending Save</span>
              )}
            </>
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
              If you enter a username, use an approved login for this share. For a drive letter,
              select Mapped Windows drive.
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
            {isDesktop && (
              <>
                <label className="text-sm sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                  />{" "}
                  Remember password on this computer
                </label>
                <p className="text-xs sm:col-span-2">
                  {invalidNetwork
                    ? "Enter a server and shared folder. An IP address alone is incomplete."
                    : missingUser
                      ? "Enter a username with the password."
                      : login === "saved"
                        ? "A login is saved. An unchecked replacement lasts only until restart. Forget Login removes the saved login for this share and any matching older scanner login."
                        : login === "session"
                          ? "Using a temporary login until the app closes. Any previously saved login will apply again after restart."
                          : "Leave both fields blank for Windows access. A new password is temporary unless you choose to remember it."}
                </p>
                <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                  <Button
                    variant="outline"
                    disabled={
                      !sourceCommitted(s) ||
                      testing !== undefined ||
                      invalidNetwork ||
                      !!missingUser ||
                      s.enabled === false
                    }
                    onClick={() => void testConnection(s, i)}
                  >
                    Test Connection
                  </Button>
                  {(login === "saved" || login === "session") && (
                    <Button
                      variant="outline"
                      disabled={!sourceCommitted(s)}
                      onClick={() => void editor.forgetLogin(s)}
                    >
                      Forget Login
                    </Button>
                  )}
                  {!sourceCommitted(s) && (
                    <span className="text-xs">
                      Save the folder before testing, or use Connect &amp; Save to do both.
                    </span>
                  )}
                </div>
              </>
            )}
            <details className="sm:col-span-2" hidden={login !== "legacy" && login !== "required"}>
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
        {isDesktop && (
          <Button
            disabled={
              !qa.settingsReady ||
              qa.reloadRequired ||
              draft.conflict ||
              !configured ||
              !!missingUser ||
              (invalidNetwork && !!window.ctqaPortableEnabled) ||
              (mapped && !/^[a-z]:[\\/]/i.test(s.path.trim())) ||
              s.enabled === false
            }
            onClick={() => void save(s.id, remember)}
          >
            Connect &amp; Save
          </Button>
        )}
        <div className="flex flex-wrap items-center gap-2 sm:col-span-3 border-t pt-2">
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
          <p className="text-xs text-muted-foreground">
            Disable or disconnect takes effect on Save. Reports and history are retained. Windows
            drive mappings are never removed.
          </p>
        </div>
      </div>
    </div>
  );
}
