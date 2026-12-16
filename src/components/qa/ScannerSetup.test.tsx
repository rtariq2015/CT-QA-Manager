import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useScannerSetup } from "./useScannerSetup";
import {
  addSetupScanner,
  createSetupDraft,
  editSetupDraft,
  editSetupUnit,
  linkSetupFolder,
  refreshSetupDraft,
} from "@/lib/qa-setup";
import * as fs from "node:fs";
import * as path from "node:path";
import { setupDesktop } from "@/test/setup-desktop";
import { QaProvider, useQa } from "@/lib/qa-store";
import { SETTINGS_KEY, normalizeConfig, parseSettingsJson } from "@/lib/qa-settings";
import { newSource, newUnit } from "@/lib/qa-identity";
import { ScannerLights } from "./FolderStatus";
import { recordFolderCheck, _reset } from "@/lib/qa-logger";
import { makeBackup } from "@/lib/qa-backup";
import { pauseImports } from "@/lib/qa-import-gate";
import {
  persistSettings,
  recoverSettings,
  SETTINGS_JOURNAL,
  type SettingsIO,
} from "@/lib/qa-settings-transaction";
import { createHash } from "node:crypto";
const notices = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: notices }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { component: ComponentType }) => options,
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/components/qa/DriveBackup", () => ({ DriveBackup: () => null }));
import { Route } from "@/routes/settings";
// These named cases require positive directory-sync setup durability, unavailable on Windows.
const posixSetup = it.skipIf(process.platform === "win32");

const Settings = (Route as unknown as { component: ComponentType }).component;
// Managed setup is still used outside Settings. Exercise the actual shared hook
// and provider via action controls, retaining the native durability/expiry tests
// after Settings intentionally stops offering managed creation and preview.
function ManagedSetupControls() {
  const qa = useQa();
  const [draft, update] = useState(() => createSetupDraft(qa.config));
  const current = useRef(draft);
  current.current = draft;
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState("");
  function install(next: typeof draft) {
    current.current = next;
    update(next);
  }
  useEffect(() => {
    install(refreshSetupDraft(current.current, qa.config));
  }, [qa.config]);
  const setup = useScannerSetup({
    draft,
    committed: qa.config,
    reports: qa.reports,
    current: () => current.current,
    install,
    reserve: () => {
      if (busy.current || !qa.settingsReady) return false;
      busy.current = true;
      setSaving(true);
      return true;
    },
    release: () => {
      busy.current = false;
      setSaving(false);
    },
    error: setError,
  });
  async function save() {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      const next = setup.target();
      const plan = await setup.forSave(next);
      const result = await qa.saveConfig(next, undefined, current.current.baseToken, plan);
      setup.reset(true);
      install(createSetupDraft(result ?? next));
      notices.success("saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return (
    <>
      <button disabled={saving} onClick={() => void save()}>
        {saving ? "Saving…" : "Save"}
      </button>
      <fieldset disabled={saving || !qa.settingsReady}>
        <button onClick={() => setAdding(true)}>Add scanner</button>
        {adding && (
          <>
            <label>
              Scanner name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Scanner location (optional)
              <input value={location} onChange={(e) => setLocation(e.target.value)} />
            </label>
            <button
              onClick={() => {
                install(addSetupScanner(current.current, name, "xcite", "", "local", "", location));
                setAdding(false);
              }}
            >
              Add scanner to draft
            </button>
          </>
        )}
        {draft.value.units.map((unit) => (
          <div key={unit.id} data-unit-id={unit.id}>
            <label>
              Scanner display name
              <input
                value={unit.name}
                onChange={(e) => {
                  if (!busy.current)
                    install(editSetupUnit(current.current, unit.id, { name: e.target.value }));
                }}
              />
            </label>
          </div>
        ))}
        <button role="tab">Schedule</button>
        <button role="tab">Scanner folders</button>
        <label>
          Monthly due day
          <input
            value={draft.value.dueDay}
            onChange={(e) =>
              install(editSetupDraft(current.current, { dueDay: Number(e.target.value) }))
            }
          />
        </label>
        <label>
          Link folder to scanner
          <select value={link} onChange={(e) => setLink(e.target.value)}>
            <option value="" />
            {draft.value.units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => install(linkSetupFolder(current.current, link, "", "local"))}>
          Link folder
        </button>
        {draft.value.sources.map((source) => (
          <div data-source-id={source.id} key={source.id}>
            <label>
              Folder path
              <input readOnly value={source.path} />
            </label>
            <button onClick={() => void setup.choose(source.id!, "existing")}>
              Choose existing folder
            </button>
            <button
              disabled={!setup.capability.managed}
              onClick={() => void setup.choose(source.id!, "managed")}
            >
              Create local child
            </button>
            <p>Awaiting check</p>
          </div>
        ))}
        <button onClick={() => void setup.prepare()}>Preview folder changes</button>
        <button
          onClick={() => {
            setup.reset();
            install(createSetupDraft(qa.config));
            setError("");
          }}
        >
          Cancel pending changes
        </button>
      </fieldset>
      <p>{setup.capability.reason}</p>
      {setup.preview && (
        <div>
          <p>These exact paths are ready for the pending Save:</p>
          {setup.preview.intakes.map((row) => (
            <p key={row.sourceId}>Reports arrive here: {row.path}</p>
          ))}
          {setup.preview.archives.map((path) => (
            <p key={path}>New saved copies go here: {path}</p>
          ))}
          {!setup.preview.archives.length && <p>No new library folders are created.</p>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!qa.settingsReady && <p role="alert">Folder/settings recovery is paused.</p>}
    </>
  );
}
const fixtures: Awaited<ReturnType<typeof setupDesktop>>[] = [];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  pauseImports();
  notices.success.mockClear();
  notices.error.mockClear();
  delete (window as unknown as { ctqaDesktop?: unknown }).ctqaDesktop;
  for (const fixture of fixtures.splice(0)) fixture.dispose();
});
async function start(existing = true, managedUnavailable = false) {
  const f = await setupDesktop((folders) => {
    const unit = newUnit("Old Xcite", "xcite");
    return normalizeConfig({
      schemaVersion: 3,
      units: existing ? [unit] : [],
      sources: existing ? [newSource(unit, folders.original)] : [],
      identifierMappings: [],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  if (managedUnavailable)
    f.bridge.setupCapabilities = async () => ({
      existing: true,
      managed: "unavailable",
      reason: "Windows managed folders not supported yet",
    });
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  localStorage.setItem("qa-filings", '{"r42":"Monthly","__proto__":"Other"}');
  Object.assign(window, { ctqaDesktop: f.bridge });
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <ManagedSetupControls />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.catalogReadyForScan).toBe(true));
  return {
    ...f,
    get qa() {
      return qa;
    },
  };
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
function rows() {
  return [...document.querySelectorAll<HTMLElement>("[data-source-id]")];
}
async function choose(
  row: HTMLElement,
  purpose: "existing" | "managed",
  f: Awaited<ReturnType<typeof start>>,
  folder: string | null | Error,
) {
  f.queue.push(folder);
  await act(async () =>
    within(row)
      .getByRole<HTMLButtonElement>("button", {
        name: purpose === "existing" ? /^Choose existing folder/ : /^Create local child/,
      })
      .click(),
  );
  await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
}
async function preview() {
  await act(async () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Preview folder changes" }).click(),
  );
  await screen.findByText("These exact paths are ready for the pending Save:");
}
posixSetup(
  "stages details/schedule and explicit read-only intake, previews actual suffixed archive, and saves whole target once",
  async () => {
    const f = await start(false);
    fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
    change("Scanner name", "New Xcite");
    change("Scanner location (optional)", "Bay Ridge");
    fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
    const unitId = document.querySelector<HTMLElement>("[data-unit-id]")!.dataset["unitId"]!;
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Schedule" }));
    fireEvent.click(screen.getByRole("tab", { name: "Schedule" }));
    change("Monthly due day", "21");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Scanner folders" }));
    fireEvent.click(screen.getByRole("tab", { name: "Scanner folders" }));
    fs.chmodSync(f.folders.second, 0o555);
    try {
      await choose(rows()[0]!, "existing", f, f.folders.second);
      expect(f.qa.config.units).toHaveLength(0);
      expect(fs.existsSync(f.library)).toBe(false);
      await preview();
      expect(fs.existsSync(f.library)).toBe(false);
      const request = vi.mocked(f.bridge.previewSetup!).mock.calls[0]![0],
        target = parseSettingsJson(request.target),
        unit = target.units[0]!;
      expect(unit.id).toBe(unitId);
      expect(unit.archiveRoot).toContain(unitId.slice(5));
      expect(unit.archiveRoot).toMatch(/New-Xcite--Bay-Ridge/);
      expect(screen.getByText(`Reports arrive here: ${f.folders.second}`)).toBeInTheDocument();
      expect(
        screen.getByText(`New saved copies go here: ${path.join(f.library, unit.archiveRoot)}`),
      ).toBeInTheDocument();
      await act(async () =>
        screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click(),
      );
      await waitFor(() => expect(f.qa.config.units).toHaveLength(1));
      expect(f.native.read()).toBe(request.target);
      expect(f.qa.config.dueDay).toBe(21);
      expect(f.qa.config.sources[0]?.path).toBe(f.folders.second);
      expect(f.qa.config.sources[0]?.bindingRevision).toBe(1);
      expect(vi.mocked(f.bridge.beginSetup!)).toHaveBeenCalledTimes(1);
      expect(fs.readdirSync(path.join(f.library, unit.archiveRoot))).toEqual([]);
      expect(fs.readdirSync(f.folders.second)).toEqual(["sentinel.txt"]);
      expect(fs.statSync(f.folders.second).mode & 0o222).toBe(0);
      expect(localStorage.getItem("qa-filings")).toBe('{"r42":"Monthly","__proto__":"Other"}');
      expect(f.bridge.saveLogin).not.toHaveBeenCalled();
      expect(f.bridge.approveLegacyLogin).not.toHaveBeenCalled();
    } finally {
      fs.chmodSync(f.folders.second, 0o755);
    }
  },
);
posixSetup(
  "binding-only existing-unit rebind uses D with revision2, no bootstrap or intake mutation; cancelled/denied picks retain draft",
  async () => {
    const f = await start(),
      source = f.initial.sources[0]!,
      sentinel = fs.readFileSync(path.join(f.folders.second, "sentinel.txt"));
    change("Scanner display name", "Renamed pending");
    await choose(rows()[0]!, "existing", f, null);
    expect(within(rows()[0]!).getByLabelText("Folder path")).toHaveValue(source.path);
    await choose(rows()[0]!, "existing", f, Error("Synthetic picker denied"));
    expect(screen.getByRole("alert")).toHaveTextContent("Synthetic picker denied");
    await choose(rows()[0]!, "existing", f, f.folders.second);
    await preview();
    const request = vi.mocked(f.bridge.previewSetup!).mock.calls.at(-1)![0],
      target = parseSettingsJson(request.target);
    expect(target.sources[0]?.id).toBe(source.id);
    expect(target.sources[0]?.bindingRevision).toBe(2);
    expect(screen.getByText(/No new library folders are created/)).toBeInTheDocument();
    await act(async () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click(),
    );
    await waitFor(() => expect(f.qa.config.sources[0]?.path).toBe(f.folders.second));
    expect(f.native.read()).toBe(request.target);
    expect(f.qa.config.sources[0]?.bindingRevision).toBe(2);
    expect(f.qa.config.units[0]?.archiveRoot).toBe(f.initial.units[0]?.archiveRoot);
    expect(fs.existsSync(f.library)).toBe(false);
    expect(fs.readFileSync(path.join(f.folders.second, "sentinel.txt"))).toEqual(sentinel);
  },
);
posixSetup(
  "managed selection preview invalidates on changed details, Cancel revokes without creation, and ordinary rename avoids D",
  async () => {
    const f = await start();
    await waitFor(() =>
      expect(within(rows()[0]!).getByRole("button", { name: /^Create local child/ })).toBeEnabled(),
    );
    await choose(rows()[0]!, "managed", f, f.folders.extra);
    await preview();
    expect(fs.existsSync(path.join(f.folders.extra, f.initial.units[0]!.archiveRoot))).toBe(false);
    change("Scanner display name", "Pending rename");
    await waitFor(() =>
      expect(screen.queryByText("These exact paths are ready for the pending Save:")).toBeNull(),
    );
    await act(async () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click(),
    );
    expect(f.bridge.beginSetup).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/Preview/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel pending changes" }));
    expect(fs.existsSync(path.join(f.folders.extra, f.initial.units[0]!.archiveRoot))).toBe(false);
    change("Scanner display name", "Metadata only");
    const prepared = vi.mocked(f.bridge.previewSetup!).mock.calls.length;
    await act(async () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click(),
    );
    await waitFor(() => expect(f.qa.config.units[0]?.name).toBe("Metadata only"));
    expect(vi.mocked(f.bridge.previewSetup!).mock.calls).toHaveLength(prepared);
    expect(f.bridge.beginSetup).not.toHaveBeenCalled();
  },
);
it("desktop missing D APIs refuses a new root without ordinary CAS; browser Save is metadata-only", async () => {
  const f = await start(false),
    before = f.native.read();
  delete f.bridge.previewSetup;
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Needs support");
  fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
  await act(async () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click());
  expect(screen.getByRole("alert")).toHaveTextContent(/desktop build cannot safely/);
  expect(f.native.read()).toBe(before);
  expect(f.qa.config.units).toHaveLength(0);
});
posixSetup.each(["native", "cleanup"])(
  "failed %s setup save keeps pending draft and pauses, never announces completion",
  async (failure) => {
    const f = await start();
    await choose(rows()[0]!, "existing", f, f.folders.second);
    await preview();
    f.fail(failure);
    // Binding-only cleanup has no owned artifacts: force a native-journal final acknowledgement fault instead.
    if (failure === "cleanup") f.fail("finished");
    const successes = notices.success.mock.calls.length;
    await act(async () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click(),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull());
    expect(f.qa.settingsReady).toBe(false);
    expect(within(rows()[0]!).getByLabelText("Folder path")).toHaveValue(f.folders.second);
    expect(notices.success.mock.calls).toHaveLength(successes);
    expect(fs.existsSync(f.journal)).toBe(true);
    expect(
      screen.getAllByRole("alert").some((node) => node.textContent?.includes("recovery")),
    ).toBe(true);
  },
);
posixSetup.each(["link", "rebind"] as const)(
  "actual zero-root %s pre/postcommit recovery retains IDs, exact filings and untouched intake bytes",
  async (mode) => {
    for (const phase of ["native", "committed"]) {
      const f = await setupDesktop((folders) => {
        const unit = newUnit("Existing", "xcite");
        return normalizeConfig({
          schemaVersion: 3,
          units: [unit],
          sources: [newSource(unit, folders.original)],
          assignments: {},
          identifierMappings: [],
          dueDay: 10,
          days: "every",
          sync: "launch",
        });
      });
      fixtures.push(f);
      const target = normalizeConfig({
        ...f.initial,
        sources:
          mode === "link"
            ? [...f.initial.sources, newSource(f.initial.units[0]!, f.folders.second)]
            : [{ ...f.initial.sources[0]!, path: f.folders.second, bindingRevision: 2 }],
      });
      const changed = target.sources.at(-1)!;
      f.queue.push(f.folders.second);
      const pick = await f.bridge.pickSetupFolder!("existing"),
        preview = await f.bridge.previewSetup!({
          target: (await import("@/lib/qa-settings")).buildSettingsJson(target),
          expected: f.native.read(),
          choices: [{ sourceId: changed.id!, token: pick!.token }],
        });
      expect(preview.archives).toEqual([]);
      const state = new Map([
        [SETTINGS_KEY, JSON.stringify(f.initial)],
        ["qa-filings", '{"r42":"Monthly","__proto__":"Other"}'],
      ]);
      const io: SettingsIO = {
        get: (key) => state.get(key) ?? null,
        set: (key, value) => {
          state.set(key, value);
        },
        remove: (key) => {
          state.delete(key);
        },
        readNative: f.bridge.readSettings,
        writeNative: async (next, expected) => f.bridge.compareSettings!(expected, next),
        setup: {
          assertSetupAvailable: f.bridge.assertSetupAvailable!,
          beginSetup: f.bridge.beginSetup!,
          commitSetup: f.bridge.commitSetup!,
          recoverSetup: f.bridge.recoverSetup!,
          finishSetup: f.bridge.finishSetup!,
        },
      };
      const bytes = fs.readFileSync(path.join(f.folders.second, "sentinel.txt")),
        hash = createHash("sha256").update(bytes).digest("hex");
      f.fail(phase);
      await expect(persistSettings(io, target, undefined, undefined, preview)).rejects.toThrow(
        /interrupted/,
      );
      await recoverSettings(io);
      expect(JSON.parse(io.get(SETTINGS_KEY)!).sources).toEqual(
        (phase === "native" ? f.initial : target).sources,
      );
      expect(io.get("qa-filings")).toBe('{"r42":"Monthly","__proto__":"Other"}');
      expect(fs.existsSync(f.library)).toBe(false);
      expect(
        createHash("sha256")
          .update(fs.readFileSync(path.join(f.folders.second, "sentinel.txt")))
          .digest("hex"),
      ).toBe(hash);
    }
  },
);
it("browser registers a folderless scanner as metadata only and incomplete desktop never falls back to that path", async () => {
  const f = await setupDesktop(() =>
    normalizeConfig({
      schemaVersion: 3,
      units: [],
      sources: [],
      assignments: {},
      identifierMappings: [],
      dueDay: 10,
      days: "every",
      sync: "launch",
    }),
  );
  fixtures.push(f);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  const native = f.native.read();
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <Settings />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.settingsReady).toBe(true));
  expect(screen.getByText(/saving never creates folders/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
  change("Scanner name", "Browser Xcite");
  await act(async () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click());
  await waitFor(() => expect(qa.config.units).toHaveLength(1));
  expect(qa.config.sources[0]?.path).toBe("");
  expect(fs.existsSync(f.library)).toBe(false);
  expect(f.native.read()).toBe(native);
  expect(f.bridge.beginSetup).not.toHaveBeenCalled();
  expect(notices.success).toHaveBeenCalledWith(
    "Scanner settings registered in this browser. No computer folders were created or granted access.",
  );
});
posixSetup(
  "unsupported managed capability offers existing selection without promising Windows folder creation",
  async () => {
    const f = await start(true, true);
    await screen.findByText(
      "This desktop build cannot create folders on this computer. Choose an existing folder instead.",
    );
    expect(within(rows()[0]!).getByRole("button", { name: /^Create local child/ })).toBeDisabled();
    expect(within(rows()[0]!).getByRole("button", { name: /^Choose existing/ })).toBeEnabled();
    await choose(rows()[0]!, "existing", f, f.folders.second);
    await preview();
    expect(fs.existsSync(f.library)).toBe(false);
  },
);
posixSetup(
  "managed Save creates exactly the previewed dedicated child, leaves parent bytes and old archive root unchanged",
  async () => {
    const f = await start(),
      unit = f.initial.units[0]!,
      bytes = fs.readFileSync(path.join(f.folders.extra, "sentinel.txt"));
    await waitFor(() =>
      expect(within(rows()[0]!).getByRole("button", { name: /^Create local child/ })).toBeEnabled(),
    );
    await choose(rows()[0]!, "managed", f, f.folders.extra);
    await preview();
    const child = path.join(f.folders.extra, unit.archiveRoot);
    expect(screen.getByText(`Reports arrive here: ${child}`)).toBeInTheDocument();
    expect(fs.existsSync(child)).toBe(false);
    await act(async () =>
      screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click(),
    );
    await waitFor(() => expect(f.qa.config.sources[0]?.path).toBe(child));
    expect(fs.readdirSync(child)).toEqual([]);
    expect(fs.readFileSync(path.join(f.folders.extra, "sentinel.txt"))).toEqual(bytes);
    expect(f.qa.config.units[0]?.archiveRoot).toBe(unit.archiveRoot);
    expect(fs.existsSync(f.library)).toBe(false);
    expect(f.bridge.testFolder).not.toHaveBeenCalled();
    expect(screen.getByText("Awaiting check")).toBeInTheDocument();
  },
);
posixSetup(
  "duplicate Save remains one transaction and publishes no target while native CAS is deferred",
  async () => {
    const f = await start();
    await choose(rows()[0]!, "existing", f, f.folders.second);
    await preview();
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const original = f.bridge.compareSettings!;
    const compare = vi.fn(async (expected: string | null, next: string | null) => {
      await gate;
      await original(expected, next);
    });
    f.bridge.compareSettings = compare;
    const before = localStorage.getItem(SETTINGS_KEY),
      native = f.native.read(),
      save = screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ });
    try {
      act(() => {
        save.click();
        save.click();
      });
      await waitFor(() => expect(compare).toHaveBeenCalledTimes(1));
      expect(f.bridge.beginSetup).toHaveBeenCalledTimes(1);
      expect(f.qa.config).toEqual(f.initial);
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(before);
      expect(f.native.read()).toBe(native);
      expect(compare.mock.calls[0]?.[0]).toBe(native);
      expect(notices.success).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    } finally {
      await act(async () => release());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull());
    }
    expect(f.qa.config.sources[0]?.path).toBe(f.folders.second);
    expect(notices.success).toHaveBeenCalledTimes(1);
  },
);
posixSetup(
  "reserves pending preview against competing edits and rejects a changed native base before any begin",
  async () => {
    const f = await start();
    await choose(rows()[0]!, "existing", f, f.folders.second);
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const original = f.bridge.previewSetup!;
    const previewCall = vi.fn(async (request: Parameters<typeof original>[0]) => {
      await gate;
      return original(request);
    });
    f.bridge.previewSetup = previewCall;
    try {
      act(() =>
        screen.getByRole<HTMLButtonElement>("button", { name: "Preview folder changes" }).click(),
      );
      await waitFor(() => expect(previewCall).toHaveBeenCalledTimes(1));
      expect(screen.getByRole("button", { name: "Add scanner" })).toBeDisabled();
      fireEvent.change(screen.getByLabelText("Scanner display name"), {
        target: { value: "Blocked raw edit" },
      });
      expect(screen.getByLabelText("Scanner display name")).toHaveValue("Old Xcite");
      await f.native.write(
        (await import("@/lib/qa-settings")).buildSettingsJson({ ...f.initial, dueDay: 11 }),
        f.native.read(),
      );
    } finally {
      await act(async () => release());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull());
    }
    expect(screen.queryByText("These exact paths are ready for the pending Save:")).toBeNull();
    expect(f.bridge.beginSetup).not.toHaveBeenCalled();
    expect(f.qa.config).toEqual(f.initial);
    expect(screen.getByRole("alert")).toHaveTextContent(/changed/);
    expect(fs.existsSync(f.library)).toBe(false);
  },
);
it("legacy display rename exposes the naming distinction and does not move or create historical folders", async () => {
  const f = await setupDesktop((folders) => {
    const unit = newUnit("MDP Building", "drive");
    return normalizeConfig({
      schemaVersion: 3,
      units: [unit],
      sources: [newSource(unit, folders.original)],
      identifierMappings: [],
      assignments: {},
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  Object.assign(window, { ctqaDesktop: f.bridge });
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <Settings />
      <Probe />
    </QaProvider>,
  );
  await waitFor(() => expect(qa.settingsReady).toBe(true));
  expect(screen.getByText(/Renaming does not move saved reports/)).toBeInTheDocument();
  const root = f.initial.units[0]!.archiveRoot;
  change("Scanner name", "CT Drive");
  await act(async () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click());
  await waitFor(() => expect(qa.config.units[0]?.name).toBe("CT Drive"));
  expect(qa.config.units[0]?.archiveRoot).toBe(root);
  expect(f.bridge.beginSetup).not.toHaveBeenCalled();
  expect(fs.existsSync(f.library)).toBe(false);
  expect(screen.getByText(`Saved-copy root: QA Library / ${root}`)).toBeInTheDocument();
});
posixSetup(
  "zero-root native plans refuse true no-op, revoked selection and stale CAS without creating library folders",
  async () => {
    const f = await setupDesktop((folders) => {
      const unit = newUnit("Existing", "xcite");
      return normalizeConfig({
        schemaVersion: 3,
        units: [unit],
        sources: [newSource(unit, folders.original)],
        assignments: {},
        identifierMappings: [],
        dueDay: 10,
        days: "every",
        sync: "launch",
      });
    });
    fixtures.push(f);
    const { buildSettingsJson } = await import("@/lib/qa-settings");
    await expect(
      f.store.preview(f.owner, {
        target: buildSettingsJson({ ...f.initial, dueDay: 11 }),
        expected: f.native.read(),
        choices: [],
      }),
    ).rejects.toThrow(/No new folders or changed/);
    f.queue.push(f.folders.second);
    const selected = await f.bridge.pickSetupFolder!("existing");
    const target = normalizeConfig({
      ...f.initial,
      sources: [{ ...f.initial.sources[0]!, path: f.folders.second, bindingRevision: 2 }],
    });
    await f.bridge.cancelSetup!(selected!.token);
    await expect(
      f.bridge.previewSetup!({
        target: buildSettingsJson(target),
        expected: f.native.read(),
        choices: [{ sourceId: target.sources[0]!.id!, token: selected!.token }],
      }),
    ).rejects.toThrow(/changed/);
    f.queue.push(f.folders.second);
    const fresh = await f.bridge.pickSetupFolder!("existing"),
      expected = f.native.read();
    const plan = await f.bridge.previewSetup!({
      target: buildSettingsJson(target),
      expected,
      choices: [{ sourceId: target.sources[0]!.id!, token: fresh!.token }],
    });
    await f.native.write(buildSettingsJson({ ...f.initial, dueDay: 12 }), expected);
    const now = f.native.read();
    await expect(
      f.store.begin(
        f.owner,
        plan.token,
        expected,
        { settings: JSON.stringify(f.initial), filings: null },
        plan.digest,
      ),
    ).rejects.toThrow(/changed/);
    expect(f.native.read()).toBe(now);
    expect(fs.existsSync(f.journal)).toBe(false);
    expect(fs.existsSync(f.library)).toBe(false);
    expect(fs.readdirSync(f.folders.second)).toEqual(["sentinel.txt"]);
  },
);
it("metadata Restore retains names/filings/paths but clears prior session reachability until an actual fresh check", async () => {
  const f = await setupDesktop((folders) => {
    const unit = newUnit("Restored Xcite", "xcite");
    return normalizeConfig({
      schemaVersion: 3,
      units: [unit],
      sources: [newSource(unit, folders.original)],
      assignments: {},
      identifierMappings: [],
      dueDay: 10,
      days: "every",
      sync: "launch",
    });
  });
  fixtures.push(f);
  _reset();
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f.initial));
  localStorage.setItem("qa-filings", '{"r42":"Monthly"}');
  Object.assign(window, { ctqaDesktop: f.bridge });
  recordFolderCheck(f.initial.sources[0]!, true);
  let qa!: ReturnType<typeof useQa>;
  function Probe() {
    qa = useQa();
    return null;
  }
  render(
    <QaProvider>
      <Settings />
      <ScannerLights />
      <Probe />
    </QaProvider>,
  );
  await screen.findByRole("img", { name: "All folder checks succeeded" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Backup & help" }));
  fireEvent.click(screen.getByRole("tab", { name: "Backup & help" }));
  const backup = makeBackup({ r42: "Daily" }, { ...f.initial, dueDay: 19 });
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Restore backup"), {
      target: { files: [{ text: async () => JSON.stringify(backup) }] },
    }),
  );
  await waitFor(() => expect(notices.success).toHaveBeenCalledWith("Restored 1 filing decisions"));
  expect(await screen.findByRole("img", { name: "Folder checks pending" })).not.toHaveClass(
    "bg-ok",
  );
  expect(qa.config.sources).toEqual(f.initial.sources);
  expect(qa.overrides["r42"]).toBe("Daily");
  expect(fs.existsSync(f.library)).toBe(false);
  expect(f.bridge.beginSetup).not.toHaveBeenCalled();
  act(() => recordFolderCheck(qa.config.sources[0]!, true));
  expect(screen.getByRole("img", { name: "All folder checks succeeded" })).toBeInTheDocument();
  _reset();
});

// Spy clocks without replacing timers: DOM wait/cleanup and native async work stay real.
function preparationClock() {
  const wall = Date.now(),
    monotonic = performance.now();
  let wallElapsed = 0,
    monotonicElapsed = 0;
  vi.spyOn(Date, "now").mockImplementation(() => wall + wallElapsed);
  vi.spyOn(performance, "now").mockImplementation(() => monotonic + monotonicElapsed);
  return {
    at(milliseconds: number) {
      wallElapsed = milliseconds;
      monotonicElapsed = milliseconds;
    },
    wallAt(milliseconds: number) {
      wallElapsed = milliseconds;
    },
  };
}
const minute = 60 * 1000;
async function clickSave() {
  await act(async () => screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).click());
}
function unchangedPreparation(f: Awaited<ReturnType<typeof start>>) {
  const local = localStorage.getItem(SETTINGS_KEY),
    native = f.native.read(),
    filings = localStorage.getItem("qa-filings"),
    write = vi.spyOn(Storage.prototype, "setItem"),
    save = vi.spyOn(f.qa, "saveConfig");
  return () => {
    expect(save).not.toHaveBeenCalled();
    expect(
      write.mock.calls.filter(([key]) =>
        [SETTINGS_KEY, SETTINGS_JOURNAL, "qa-filings"].includes(key),
      ),
    ).toEqual([]);
    expect(f.bridge.beginSetup).not.toHaveBeenCalled();
    expect(f.bridge.compareSettings).not.toHaveBeenCalled();
    expect(localStorage.getItem(SETTINGS_JOURNAL)).toBeNull();
    expect(fs.existsSync(f.journal)).toBe(false);
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(local);
    expect(localStorage.getItem("qa-filings")).toBe(filings);
    expect(f.native.read()).toBe(native);
    expect(f.qa.config).toEqual(f.initial);
    expect(f.qa.settingsReady).toBe(true);
    expect(f.qa.catalogReadyForScan).toBe(true);
    expect(notices.success).not.toHaveBeenCalled();
  };
}
posixSetup.each(["Save", "Preview"])(
  "selection at0, preview at9, %s at11 refuses before persistence; fresh reselection saves exactly once",
  async (action) => {
    const f = await start(),
      clock = preparationClock();
    change("Scanner display name", "Retained pending name");
    await choose(rows()[0]!, "existing", f, f.folders.second);
    const selection = vi.mocked(f.bridge.pickSetupFolder!).mock.results[0]!;
    const picked = await selection.value;
    clock.at(9 * minute);
    await preview();
    const firstPlan = await vi.mocked(f.bridge.previewSetup!).mock.results[0]!.value;
    const noWrites = unchangedPreparation(f);
    clock.at(11 * minute);
    await act(async () =>
      screen
        .getByRole<HTMLButtonElement>("button", {
          name: action === "Save" ? /^Save$/ : "Preview folder changes",
        })
        .click(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/expired.*Choose.*preview again/);
    expect(screen.queryByText("These exact paths are ready for the pending Save:")).toBeNull();
    expect(screen.getByLabelText("Scanner display name")).toHaveValue("Retained pending name");
    expect(within(rows()[0]!).getByLabelText("Folder path")).toHaveValue(f.folders.second);
    noWrites();
    expect(f.bridge.cancelSetup).toHaveBeenCalledWith(firstPlan.token);
    expect(f.bridge.cancelSetup).toHaveBeenCalledWith(picked!.token);
    expect(f.bridge.previewSetup).toHaveBeenCalledTimes(1);
    // Repeating Preview cannot resurrect cancelled references or renew the old grant.
    await act(async () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Preview folder changes" }).click(),
    );
    expect(f.bridge.previewSetup).toHaveBeenCalledTimes(1);
    noWrites();
    await choose(rows()[0]!, "existing", f, f.folders.second);
    await preview();
    const request = vi.mocked(f.bridge.previewSetup!).mock.calls.at(-1)![0];
    expect(request.expected).toBe(f.native.read());
    expect(parseSettingsJson(request.target).sources[0]?.id).toBe(f.initial.sources[0]?.id);
    expect(parseSettingsJson(request.target).sources[0]?.bindingRevision).toBe(2);
    await clickSave();
    await waitFor(() => expect(f.qa.config.units[0]?.name).toBe("Retained pending name"));
    expect(f.bridge.beginSetup).toHaveBeenCalledTimes(1);
    expect(f.bridge.compareSettings).toHaveBeenCalledTimes(1);
    expect(f.native.read()).toBe(request.target);
    expect(localStorage.getItem("qa-filings")).toBe('{"r42":"Monthly","__proto__":"Other"}');
    expect(f.bridge.saveLogin).not.toHaveBeenCalled();
    expect(f.bridge.approveLegacyLogin).not.toHaveBeenCalled();
  },
);
posixSetup.each([10 * minute - 1, 10 * minute])(
  "folderless archive plan uses its own conservative exact boundary at %ims",
  async (age) => {
    const f = await start(false),
      clock = preparationClock();
    fireEvent.click(screen.getByRole("button", { name: "Add scanner" }));
    change("Scanner name", "Folderless pending");
    fireEvent.click(screen.getByRole("button", { name: "Add scanner to draft" }));
    const unitId = document.querySelector<HTMLElement>("[data-unit-id]")!.dataset["unitId"];
    await preview();
    const noWrites = unchangedPreparation(f);
    clock.at(age);
    await clickSave();
    if (age === 10 * minute) {
      noWrites();
      expect(screen.getByRole("alert")).toHaveTextContent(/expired/);
      expect(document.querySelector<HTMLElement>("[data-unit-id]")!.dataset["unitId"]).toBe(unitId);
      expect(f.bridge.cancelSetup).toHaveBeenCalled();
      await preview();
      await clickSave();
    }
    await waitFor(() => expect(f.qa.config.units).toHaveLength(1));
    expect(f.qa.config.units[0]?.id).toBe(unitId);
    expect(f.bridge.beginSetup).toHaveBeenCalledTimes(1);
    expect(f.bridge.pickSetupFolder).not.toHaveBeenCalled();
  },
);
posixSetup(
  "multiple selections retain earliest deadline instead of the younger selection/plan",
  async () => {
    const f = await start(),
      clock = preparationClock();
    change("Link folder to scanner", f.initial.units[0]!.id);
    fireEvent.click(screen.getByRole("button", { name: /^Link folder$/ }));
    const secondId = rows()[1]!.dataset["sourceId"];
    await choose(rows()[0]!, "existing", f, f.folders.second);
    clock.at(8 * minute);
    await choose(rows()[1]!, "existing", f, f.folders.extra);
    clock.at(9 * minute);
    await preview();
    const noWrites = unchangedPreparation(f);
    clock.at(10 * minute);
    await clickSave();
    noWrites();
    expect(screen.getByRole("alert")).toHaveTextContent(/expired/);
    expect(rows()[1]!.dataset["sourceId"]).toBe(secondId);
    expect(within(rows()[1]!).getByLabelText("Folder path")).toHaveValue(f.folders.extra);
    const tokens = await Promise.all(
      vi.mocked(f.bridge.pickSetupFolder!).mock.results.map((r) => r.value),
    );
    for (const value of tokens) expect(f.bridge.cancelSetup).toHaveBeenCalledWith(value!.token);
  },
);
for (const phase of ["picker", "preview", "preview-read", "save-read"] as const) {
  it.skipIf(process.platform === "win32" && (phase === "preview" || phase === "save-read"))(
    `expires during awaited ${phase} without publishing persistence or attaching late tokens`,
    async () => {
      const f = await start(),
        clock = preparationClock();
      if (phase !== "picker") await choose(rows()[0]!, "existing", f, f.folders.second);
      if (phase === "save-read") await preview();
      let release: () => void = () => {};
      const gate = new Promise<void>((done) => {
        release = done;
      });
      let requested = false;
      if (phase === "picker") {
        const original = f.bridge.pickSetupFolder!;
        f.bridge.pickSetupFolder = vi.fn(async (purpose) => {
          const result = await original(purpose);
          requested = true;
          await gate;
          return result;
        });
        f.queue.push(f.folders.second);
      } else if (phase === "preview") {
        const original = f.bridge.previewSetup!;
        f.bridge.previewSetup = vi.fn(async (request) => {
          const result = await original(request);
          requested = true;
          await gate;
          return result;
        });
      } else {
        const original = f.bridge.readSettings!;
        f.bridge.readSettings = async () => {
          const result = await original();
          requested = true;
          await gate;
          return result;
        };
      }
      const noWrites = unchangedPreparation(f);
      try {
        act(() =>
          screen
            .getByRole<HTMLButtonElement>("button", {
              name:
                phase === "picker"
                  ? /^Choose existing folder/
                  : phase === "save-read"
                    ? /^Save$/
                    : "Preview folder changes",
            })
            .click(),
        );
        await waitFor(() => expect(requested).toBe(true));
        clock.at(10 * minute);
      } finally {
        await act(async () => release());
        await waitFor(() => expect(screen.getByRole("button", { name: /^Save$/ })).toBeEnabled());
      }
      noWrites();
      expect(screen.getByRole("alert")).toHaveTextContent(/expired/);
      expect(screen.queryByText("These exact paths are ready for the pending Save:")).toBeNull();
      expect(f.bridge.cancelSetup).toHaveBeenCalled();
    },
  );
}
posixSetup.each(["rollback", "monotonic"])(
  "%s clock changes cannot extend preparation authority",
  async (mode) => {
    const f = await start(),
      clock = preparationClock();
    await choose(rows()[0]!, "existing", f, f.folders.second);
    await preview();
    const noWrites = unchangedPreparation(f);
    if (mode === "rollback") clock.wallAt(-1);
    else {
      clock.at(11 * minute);
      clock.wallAt(2 * minute);
    }
    await clickSave();
    noWrites();
    expect(screen.getByRole("alert")).toHaveTextContent(/expired/);
  },
);
