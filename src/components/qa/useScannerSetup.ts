import { useEffect, useRef, useState } from "react";
import { desktop, type SetupBridge, type SetupPreview } from "@/lib/qa-desktop";
import {
  buildSettingsJson,
  parseSettingsJson,
  type UnitConfig,
  type Source,
} from "@/lib/qa-settings";
import {
  editSetupDraft,
  settingsBaseToken,
  setupDraftToken,
  setupRequirements,
  type SetupDraft,
} from "@/lib/qa-setup";
import { reconcileConfig } from "@/lib/qa-identity";
import type { Report } from "@/lib/qa-data";
import { sha256 } from "../../../electron/unit-schema.mjs";
interface Context {
  existingFoldersOnly?: boolean;
  draft: SetupDraft;
  committed: UnitConfig;
  reports: Report[];
  current(): SetupDraft;
  install(value: SetupDraft): void;
  reserve(): boolean;
  release(): void;
  error(message: string): void;
}
// Native tokens last ten minutes. Start client clocks before requests so transport
// time cannot extend that authority; either clock can conservatively expire them.
const preparationTtl = 10 * 60 * 1000;
interface Issued {
  wall: number;
  monotonic: number;
}
const issuedNow = (): Issued => ({ wall: Date.now(), monotonic: performance.now() });
interface Selection {
  issued: Issued;
  token: string;
  path: string;
  signature: string;
}
interface Prepared {
  issued: Issued;
  native: SetupPreview;
  stamp: string;
  base: string;
  expected: string | null;
  target: UnitConfig;
}
function nativeSetup(): import("@/lib/qa-desktop").DesktopBridge & SetupBridge {
  const bridge = desktop();
  if (
    !bridge ||
    !bridge.readSettings ||
    !bridge.pickSetupFolder ||
    !bridge.previewSetup ||
    !bridge.beginSetup ||
    !bridge.commitSetup ||
    !bridge.recoverSetup ||
    !bridge.finishSetup ||
    !bridge.cancelSetup ||
    !bridge.assertSetupAvailable ||
    !bridge.setupCapabilities
  )
    throw Error(
      "This desktop build cannot safely set up folders. Update the desktop app; pending settings were retained.",
    );
  return bridge as import("@/lib/qa-desktop").DesktopBridge & SetupBridge;
}
const signature = (source: Source, value: UnitConfig) =>
  JSON.stringify([
    source.id,
    source.unitId,
    source.path,
    source.kind,
    value.units.find((unit) => unit.id === source.unitId)?.archiveRoot,
  ]);
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Folder setup could not be completed";
const cancelToken = (token: string) => {
  void desktop()
    ?.cancelSetup?.(token)
    .catch(() => {});
};
export function useScannerSetup(context: Context) {
  const ctx = useRef(context);
  ctx.current = context;
  const selected = useRef(new Map<string, Selection>()),
    prepared = useRef<Prepared | null>(null),
    begun = useRef(false),
    alive = useRef(true);
  const [preview, setPreview] = useState<SetupPreview | null>(null);
  const [capability, setCapability] = useState<{ managed: boolean; reason: string }>({
    managed: false,
    reason: "Checking desktop folder setup support…",
  });
  const [chosen, setChosen] = useState<string[]>([]);
  const committedStamp = settingsBaseToken(context.committed),
    previousCommitted = useRef(committedStamp);
  const stamp = setupDraftToken(context.draft.value);
  function clearPreview() {
    const old = prepared.current;
    prepared.current = null;
    setPreview(null);
    if (old && !begun.current) {
      cancelToken(old.native.token);
      for (const row of old.native.intakes) {
        const grant = selected.current.get(row.sourceId);
        if (grant) cancelToken(grant.token);
        selected.current.delete(row.sourceId);
      }
      setChosen([...selected.current.keys()]);
    }
  }
  function requireFresh(...issued: Issued[]) {
    const now = issuedNow();
    if (
      issued.some(
        (start) =>
          !Number.isFinite(now.wall - start.wall) ||
          !Number.isFinite(now.monotonic - start.monotonic) ||
          now.wall < start.wall ||
          now.monotonic < start.monotonic ||
          now.wall - start.wall >= preparationTtl ||
          now.monotonic - start.monotonic >= preparationTtl,
      )
    ) {
      // This is only called before execution can begin. Never reinterpret an
      // uncertain durable transaction using a renderer clock.
      if (!begun.current) {
        clearPreview();
        for (const grant of selected.current.values()) cancelToken(grant.token);
        selected.current.clear();
        setChosen([]);
      }
      throw Error(
        "Folder selection or preview expired. Choose the folders and preview again; pending edits were retained.",
      );
    }
  }
  function requirePreparationFresh() {
    requireFresh(
      ...[...selected.current.values()].map((grant) => grant.issued),
      ...(prepared.current ? [prepared.current.issued] : []),
    );
  }
  function sync() {
    if (begun.current) return;
    const value = ctx.current.current().value;
    const external = previousCommitted.current !== settingsBaseToken(ctx.current.committed);
    if (external) previousCommitted.current = settingsBaseToken(ctx.current.committed);
    if (prepared.current && (external || prepared.current.stamp !== setupDraftToken(value)))
      clearPreview();
    for (const [key, grant] of selected.current) {
      const source = value.sources.find((item) => item.id === key);
      if (external || !source || grant.signature !== signature(source, value)) {
        cancelToken(grant.token);
        selected.current.delete(key);
      }
    }
    setChosen([...selected.current.keys()]);
  }
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    syncRef.current();
  }, [stamp, committedStamp]); // validate synchronously again before every action
  useEffect(() => {
    alive.current = true;
    const permissions = selected.current;
    const bridge = desktop();
    if (!bridge)
      setCapability({
        managed: false,
        reason:
          "Browser Save registers settings only; it creates no computer folders. Folder permission is requested separately on Folders.",
      });
    else {
      try {
        const native = nativeSetup();
        void native
          .setupCapabilities()
          .then((result) => {
            if (alive.current)
              setCapability({
                managed: result.managed === "requires-local-proof",
                reason:
                  result.managed === "requires-local-proof"
                    ? "Choose an existing local base; its new child is created only after Save."
                    : "This desktop build cannot create folders on this computer. Choose an existing folder instead.",
              });
          })
          .catch(() => {
            if (alive.current)
              setCapability({
                managed: false,
                reason:
                  "Folder setup availability could not be checked. Pending settings were retained.",
              });
          });
      } catch (error) {
        setCapability({ managed: false, reason: message(error) });
      }
    }
    return () => {
      alive.current = false;
      if (!begun.current) {
        for (const grant of permissions.values()) cancelToken(grant.token);
        if (prepared.current) cancelToken(prepared.current.native.token);
      }
    };
  }, []);
  function target() {
    const current = ctx.current.current();
    if (current.conflict || current.baseToken !== settingsBaseToken(ctx.current.committed))
      throw Error(
        "Settings changed elsewhere; reload before previewing or saving. Pending edits were retained.",
      );
    const reconciled = reconcileConfig(ctx.current.committed, current.value, ctx.current.reports);
    return parseSettingsJson(buildSettingsJson(reconciled));
  }
  async function choose(sourceId: string, purpose: "existing" | "managed") {
    if (!ctx.current.reserve()) return;
    let token: string | undefined;
    const before = setupDraftToken(ctx.current.current().value),
      base = ctx.current.current().baseToken;
    try {
      sync();
      clearPreview();
      const native = nativeSetup();
      if (purpose === "managed" && !capability.managed) throw Error(capability.reason);
      const issued = issuedNow();
      const result = await native.pickSetupFolder(purpose);
      if (!result) return;
      token = result.token;
      requireFresh(issued);
      const current = ctx.current.current();
      if (
        !alive.current ||
        setupDraftToken(current.value) !== before ||
        current.baseToken !== base ||
        current.conflict
      )
        throw Error("Settings changed while choosing a folder; choose again.");
      const source = current.value.sources.find((item) => item.id === sourceId),
        unit = current.value.units.find((item) => item.id === source?.unitId);
      if (!source || !unit || unit.retired) throw Error("Choose an active physical scanner first");
      const separator = result.path.includes("\\") ? "\\" : "/";
      const path =
        purpose === "existing"
          ? result.path
          : result.path.replace(/[\\/]+$/, "") + separator + unit.archiveRoot;
      const value = editSetupDraft(current, {
        sources: current.value.sources.map((item) =>
          item.id === sourceId
            ? { ...item, path, ...(purpose === "managed" ? { kind: "local" as const } : {}) }
            : item,
        ),
      });
      const updated = value.value.sources.find((item) => item.id === sourceId)!;
      const old = selected.current.get(sourceId);
      if (old) cancelToken(old.token);
      selected.current.set(sourceId, {
        issued,
        token,
        path,
        signature: signature(updated, value.value),
      });
      ctx.current.install(value);
      setChosen([...selected.current.keys()]);
      token = undefined;
    } catch (error) {
      ctx.current.error(message(error));
    } finally {
      if (token) cancelToken(token);
      ctx.current.release();
    }
  }
  async function prepare() {
    if (!ctx.current.reserve()) return;
    let token: string | undefined;
    try {
      sync();
      requirePreparationFresh();
      const current = ctx.current.current(),
        next = target(),
        start = setupDraftToken(current.value);
      const requirements = setupRequirements(ctx.current.committed, next);
      if (!requirements.archiveUnits.length && !requirements.sources.length)
        throw Error("No folder changes are pending. Save scanner details or schedule directly.");
      const native = nativeSetup();
      const choices = requirements.sources.map((source) => {
        const grant = selected.current.get(source.id!);
        if (!grant || grant.signature !== signature(source, next))
          throw Error("Choose each new or changed intake folder before previewing.");
        return { sourceId: source.id!, token: grant.token };
      });
      const expected = await native.readSettings();
      requirePreparationFresh();
      if (!alive.current || start !== setupDraftToken(ctx.current.current().value))
        throw Error("Settings changed; preview again.");
      if (expected === null || settingsBaseToken(parseSettingsJson(expected)) !== current.baseToken)
        throw Error(
          "Desktop settings changed; reload before previewing again. Pending edits were retained.",
        );
      if (prepared.current) {
        if (prepared.current.expected === expected && prepared.current.stamp === start) {
          setPreview(prepared.current.native);
          return;
        }
        clearPreview();
        throw Error("Desktop settings changed; choose the folders and preview again.");
      }
      const issued = issuedNow();
      const result = await native.previewSetup({
        target: buildSettingsJson(next),
        expected,
        choices,
      });
      token = result.token;
      requireFresh(issued);
      requirePreparationFresh();
      if (
        !alive.current ||
        start !== setupDraftToken(ctx.current.current().value) ||
        current.baseToken !== ctx.current.current().baseToken ||
        ctx.current.current().conflict
      )
        throw Error("Settings changed while previewing; preview again.");
      if (result.digest !== sha256(buildSettingsJson(next)))
        throw Error("Folder preview does not match pending settings");
      prepared.current = {
        issued,
        native: result,
        stamp: start,
        base: current.baseToken,
        expected,
        target: next,
      };
      setPreview(result);
      token = undefined;
    } catch (error) {
      ctx.current.error(message(error));
    } finally {
      if (token) cancelToken(token);
      ctx.current.release();
    }
  }
  async function forSave(next: UnitConfig) {
    // Settings binds existing intake paths as metadata through saveConfig's normal
    // admission/CAS/recovery. It neither creates nor adopts native directories.
    // Other callers retain the managed setup transaction and its capability checks.
    if (!desktop() || ctx.current.existingFoldersOnly) return undefined;
    const required = setupRequirements(ctx.current.committed, next);
    if (!required.archiveUnits.length && !required.sources.length) return undefined;
    const native = nativeSetup();
    sync();
    requirePreparationFresh();
    const plan = prepared.current;
    if (
      !plan ||
      plan.stamp !== setupDraftToken(ctx.current.current().value) ||
      plan.base !== ctx.current.current().baseToken ||
      plan.native.digest !== sha256(buildSettingsJson(next))
    )
      throw Error("Preview the new or changed folders before saving.");
    const expected = await native.readSettings();
    requirePreparationFresh();
    if (expected !== plan.expected) {
      clearPreview();
      throw Error(
        "Desktop settings changed; reload before previewing again. Pending edits were retained.",
      );
    }
    if (
      !alive.current ||
      plan !== prepared.current ||
      plan.stamp !== setupDraftToken(ctx.current.current().value)
    )
      throw Error("Settings changed; preview again.");
    requirePreparationFresh();
    begun.current = true;
    return { token: plan.native.token, digest: plan.native.digest };
  }
  function reset(committed = false) {
    if (begun.current && !committed) return;
    begun.current = false;
    clearPreview();
    for (const grant of selected.current.values()) cancelToken(grant.token);
    selected.current.clear();
    setChosen([]);
  }
  return {
    choose,
    prepare,
    forSave,
    target,
    reset,
    preview,
    capability,
    chosen,
    begun: begun.current,
  };
}
