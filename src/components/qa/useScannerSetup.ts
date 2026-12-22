import { preserveSchedules } from "@/lib/qa-daily-plan";
import { withScannerColors } from "@/lib/qa-scanner-colors";
import { useEffect, useRef, useState } from "react";
import { previewFolderModel } from "@/lib/qa-folder-model";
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
  previewModels?: boolean;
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
  const [progress, setProgress] = useState("");
  const preview = useRef<AbortController | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      preview.current?.abort();
    };
  }, []);
  /** The settings Save would write, checked against what is saved now. */
  function target(today: string) {
    const current = ctx.current.current();
    if (current.conflict || current.baseToken !== settingsBaseToken(ctx.current.committed))
      throw Error(
        "Settings changed elsewhere; reload before previewing or saving. Pending edits were retained.",
      );
    const reconciled = reconcileConfig(ctx.current.committed, current.value, ctx.current.reports);
    // Validate the machine-local draft. Only the portable writer removes account fields.
    return parseSettingsJson(
      toSettingsJson({
        ...reconciled,
        units: withScannerColors(preserveSchedules(ctx.current.committed, reconciled, today)),
      }),
    );
  }
  function selectModel(id: string, model: ScannerId, fromFolder?: string) {
    const current = ctx.current.current();
    if (ctx.current.committed.units.some((u) => u.id === id && !u.provisional)) return;
    const folderModels = { ...current.folderModels };
    if (fromFolder) folderModels[id] = fromFolder;
    else delete folderModels[id];
    ctx.current.install(
      editSetupDraft(
        { ...current, folderModels },
        {
          units: current.value.units.map((u) =>
            u.id === id ? { ...u, model, provisional: false } : u,
          ),
          sources: current.value.sources.map((s) =>
            s.unitId === id ? { ...s, scanner: model } : s,
          ),
        },
      ),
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
      const initial = ctx.current.current();
      const unitId = initial.value.sources.find((s) => s.id === sourceId)?.unitId;
      const candidate = initial.value.units.find((u) => u.id === unitId);
      const auto =
        ctx.current.previewModels &&
        candidate &&
        (!candidate.model || initial.folderModels?.[candidate.id] === sourceId) &&
        !ctx.current.committed.units.some((u) => u.id === unitId) &&
        bridge.pickPreview &&
        bridge.nextPreview &&
        bridge.endPreview;
      const choice = auto ? await bridge.pickPreview!() : null;
      const path = auto ? choice?.path : await bridge.pickSetupFolder();
      if (!path) return;
      try {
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
        if (!source || !unit || unit.retired)
          throw Error("Choose an active physical scanner first");
        ctx.current.install(
          editSetupDraft(
            current,
            {
              sources: current.value.sources.map((item) =>
                item.id === sourceId
                  ? { ...item, ...(ctx.current.folderChange?.(item, path) ?? { path }) }
                  : item,
              ),
            },
            sourceId,
          ),
        );
        setPicked((all) => ({ ...all, [sourceId]: path }));
        if (!choice) return;

        const pending = ctx.current.current();
        const controller = new AbortController();
        preview.current = controller;
        controller.signal.addEventListener("abort", () => {
          void bridge.endPreview!(choice.id).catch(() => {});
        });
        setProgress("Looking for QA PDFs…");
        const result = await previewFolderModel(
          bridge.nextPreview!,
          choice.id,
          controller.signal,
          setProgress,
        );
        if (!alive.current) return;
        if (
          pending !== ctx.current.current() ||
          pending.conflict ||
          base !== settingsBaseToken(ctx.current.committed)
        )
          return ctx.current.error("Settings changed. Choose the folder again.");
        if (controller.signal.aborted || !result.model)
          return ctx.current.error(
            (result.error ?? "Model check stopped.") +
              " Choose the model manually or select a QA PDF.",
          );
        selectModel(unit.id, result.model, sourceId);
      } finally {
        if (choice) {
          preview.current = null;
          setProgress("");
          await bridge.endPreview!(choice.id).catch(() => {});
        }
      }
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
  return {
    choose,
    target,
    chosen,
    detect,
    selectModel,
    progress,
    stopPreview: () => preview.current?.abort(),
  };
}
