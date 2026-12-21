import { useEffect, useRef, useState } from "react";
import { desktop } from "@/lib/qa-desktop";
import { toSettingsJson } from "../../../electron/unit-schema.mjs";
import { parseSettingsJson, type UnitConfig } from "@/lib/qa-settings";
import {
  editSetupDraft,
  settingsBaseToken,
  setupDraftToken,
  type SetupDraft,
} from "@/lib/qa-setup";
import { reconcileConfig } from "@/lib/qa-identity";
import type { Report, ScannerId } from "@/lib/qa-data";

interface Context {
  draft: SetupDraft;
  committed: UnitConfig;
  reports: Report[];
  current(): SetupDraft;
  install(value: SetupDraft): void;
  reserve(): boolean;
  release(): void;
  error(message: string): void;
  folderChange?(
    source: import("@/lib/qa-settings").Source,
    path: string,
  ): Partial<import("@/lib/qa-settings").Source>;
}
/** Pending scanner settings and the folders chosen for them. Nothing is saved or created here. */
export function useScannerSetup(context: Context) {
  const ctx = useRef(context),
    alive = useRef(true);
  ctx.current = context;
  const [picked, setPicked] = useState<Record<string, string>>({});
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  /** The settings Save would write, checked against what is saved now. */
  function target() {
    const current = ctx.current.current();
    if (current.conflict || current.baseToken !== settingsBaseToken(ctx.current.committed))
      throw Error(
        "Settings changed elsewhere; reload before previewing or saving. Pending edits were retained.",
      );
    const reconciled = reconcileConfig(ctx.current.committed, current.value, ctx.current.reports);
    // Validate the machine-local draft. Only the portable writer removes account fields.
    return parseSettingsJson(toSettingsJson(reconciled));
  }
  function selectModel(id: string, model: ScannerId) {
    const current = ctx.current.current();
    if (ctx.current.committed.units.some((u) => u.id === id && !u.provisional)) return;
    ctx.current.install(
      editSetupDraft(current, {
        units: current.value.units.map((u) =>
          u.id === id ? { ...u, model, provisional: false } : u,
        ),
        sources: current.value.sources.map((s) => (s.unitId === id ? { ...s, scanner: model } : s)),
      }),
    );
  }
  async function detect(id: string, file: File) {
    if (!ctx.current.reserve()) return;
    const original = ctx.current.current();
    try {
      const { detectSetupModel } = await import("@/lib/qa-pdf");
      const model = await detectSetupModel(file);
      if (!alive.current) return;
      if (
        original !== ctx.current.current() ||
        original.conflict ||
        original.baseToken !== settingsBaseToken(ctx.current.committed) ||
        ctx.current.committed.units.some((u) => u.id === id)
      ) {
        ctx.current.error("Settings changed. Choose the PDF again.");
        return;
      }
      selectModel(id, model);
      return model;
    } catch {
      if (alive.current)
        ctx.current.error(
          "Could not confirm one printed scanner model. Try another QA PDF or choose the model manually.",
        );
      return undefined;
    } finally {
      ctx.current.release();
    }
  }
  async function choose(sourceId: string) {
    if (!ctx.current.reserve()) return;
    const before = setupDraftToken(ctx.current.current().value),
      base = ctx.current.current().baseToken;
    try {
      const bridge = desktop();
      if (!bridge?.pickSetupFolder)
        throw Error(
          "This desktop build cannot choose folders. Update the desktop app; pending settings were retained.",
        );
      const path = await bridge.pickSetupFolder();
      if (!path) return;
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
      ctx.current.install(
        editSetupDraft(current, {
          sources: current.value.sources.map((item) =>
            item.id === sourceId
              ? { ...item, ...(ctx.current.folderChange?.(item, path) ?? { path }) }
              : item,
          ),
        }),
      );
      setPicked((all) => ({ ...all, [sourceId]: path }));
    } catch (error) {
      ctx.current.error(
        error instanceof Error ? error.message : "The folder could not be chosen. Try again.",
      );
    } finally {
      ctx.current.release();
    }
  }
  /** Folders chosen here that Save has not written yet. */
  const chosen = context.draft.value.sources.flatMap((source) =>
    source.id &&
    picked[source.id] === source.path &&
    !context.committed.sources.some((old) => old.id === source.id && old.path === source.path)
      ? [source.id]
      : [],
  );
  return { choose, target, chosen, detect, selectModel };
}
