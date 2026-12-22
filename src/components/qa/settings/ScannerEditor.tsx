import { DailyPlan } from "./DailyPlan";
import { scannerColors } from "@/lib/qa-scanner-colors";
import { ScannerColorPicker } from "./ScannerColorPicker";
import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { useConnection } from "@/components/qa/LiveLog";
import { Button } from "@/components/ui/button";
import { SCANNERS, type ScannerId } from "@/lib/qa-data";
import { folderRows, type UnitConfig } from "@/lib/qa-settings";
import { unitDisplayName } from "@/lib/qa-unit-name";
import { FolderEditor } from "./FolderEditor";
import { inp } from "./styles";
import type { SettingsEditor } from "./useSettingsEditor";

/** One physical scanner with its folders. */
export function ScannerEditor({
  editor,
  unit,
}: {
  editor: SettingsEditor;
  unit: UnitConfig["units"][number];
}) {
  const { qa, cfg, editorId, openEditor, addFolder, editUnit, set, setIdentifier } = editor;
  const conn = useConnection();
  const picker = useRef<HTMLInputElement>(null);
  const [detected, setDetected] = useState<ScannerId>();
  const [reading, setReading] = useState(false);
  const isNew = !qa.config.units.some((old) => old.id === unit.id);
  const fromFolder = editor.draft.folderModels?.[unit.id];
  const card = useRef<HTMLElement>(null);
  const folders = cfg.sources.filter((source) => source.unitId === unit.id);
  const expanded = editorId === unit.id;
  useEffect(() => {
    if (expanded && isNew) card.current?.scrollIntoView?.({ block: "start" });
  }, [expanded, isNew]);
  return (
    <section
      ref={card}
      aria-label={`Scanner ${unit.name}`}
      id={`scanner-${unit.id}`}
      data-unit-id={unit.id}
      className="scroll-mt-48 target:ring-2 target:ring-primary space-y-3 rounded-lg border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">
            <span
              aria-hidden
              className="mr-2 inline-block size-3 rounded-full ring-1 ring-foreground/25"
              style={{ backgroundColor: scannerColors(cfg.units).get(unit.id) }}
            />
            {unitDisplayName(unit, cfg.units)}
          </h3>
          <p className="text-xs text-muted-foreground">
            {SCANNERS.find((model) => model.id === unit.model)?.name ?? "Model not selected"} ·{" "}
            {folders.length} {folders.length === 1 ? "folder" : "folders"}
          </p>
        </div>
        <Button
          variant="outline"
          aria-expanded={editorId === unit.id}
          onClick={() => openEditor(unit.id)}
        >
          Edit {unit.name}
        </Button>
      </div>
      <div hidden={editorId !== unit.id} className="space-y-3" data-scanner-editor={unit.id}>
        {isNew && (
          <div className="rounded-lg bg-muted/50 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" onClick={() => picker.current?.click()}>
                {reading ? "Reading PDF…" : "Detect model from PDF"}
              </Button>
              <input
                hidden
                type="file"
                ref={picker}
                aria-label="Sample QA PDF"
                accept=".pdf,application/pdf"
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (!file) return;
                  setReading(true);
                  setDetected(await editor.setup.detect(unit.id, file));
                  setReading(false);
                }}
              />
              <span className="text-sm" role="status">
                {fromFolder && unit.model
                  ? "Detected " +
                    SCANNERS.find((m) => m.id === unit.model)?.model +
                    " from the folder. Check the model before saving."
                  : detected && unit.model === detected
                    ? "Detected " +
                      SCANNERS.find((m) => m.id === detected)?.model +
                      ". Check the model before saving."
                    : editor.isDesktop
                      ? "Choose an existing folder below to detect the model, or select it manually."
                      : "Choose one QA PDF from this scanner or select its model below."}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {editor.isDesktop
                ? "Folder detection checks the PDFs locally using Windows access. For a typed path or a folder requiring a separate login, choose the model or use one PDF. Reports import after saving."
                : "The PDF stays on this computer. This step only reads the model."}
            </p>
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            Scanner name
            <input
              className={inp}
              value={unit.name}
              onChange={(e) => editUnit(unit.id, { name: e.target.value })}
            />
          </label>
          <label className="block">
            Scanner model
            <select
              className={inp}
              value={unit.model ?? ""}
              disabled={qa.config.units.some((old) => old.id === unit.id && !old.provisional)}
              onChange={(e) => {
                setDetected(undefined);
                editor.setup.selectModel(unit.id, e.target.value as ScannerId);
              }}
            >
              <option value="" disabled>
                Choose model
              </option>
              {SCANNERS.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <DailyPlan
          key={"plan-" + unit.id}
          unit={unit}
          onChange={(dailyPlan) =>
            set({ units: cfg.units.map((u) => (u.id === unit.id ? { ...u, dailyPlan } : u)) })
          }
        />
        <ScannerColorPicker
          key={unit.id}
          unit={unit}
          units={cfg.units}
          onChoose={(color) =>
            set({
              units: cfg.units.map((item) => (item.id === unit.id ? { ...item, color } : item)),
            })
          }
        />
        {unit.provisional && (
          <div className="space-y-2 text-sm">
            <p>
              Confirm the physical scanner's model. Then the reports in its folder, old and new, are
              connected to it.
            </p>
            <Button
              variant="outline"
              disabled={!unit.model}
              onClick={() =>
                set({
                  units: cfg.units.map((item) =>
                    item.id === unit.id ? { ...item, provisional: false } : item,
                  ),
                })
              }
            >
              Confirm selected model on Save
            </Button>
          </div>
        )}
      </div>
      <div className="space-y-2">
        {folderRows(folders, conn.opened).map((row) => (
          <FolderEditor
            key={row.source.id}
            editor={editor}
            source={row.source}
            opened={Boolean(row.opened)}
            unitName={unit.name}
          />
        ))}
        {unit.provisional && (
          <p className="text-sm text-warn">
            Choose and confirm the scanner model in Edit before adding another folder.
          </p>
        )}
        <Button
          variant="outline"
          disabled={unit.provisional || !unit.model}
          onClick={() => {
            addFolder(unit.id);
          }}
        >
          <span aria-hidden="true">＋</span> Add Folder
        </Button>
      </div>
      <div hidden={editorId !== unit.id} className="space-y-3">
        <details className="space-y-2 text-sm">
          <summary>Advanced scanner details</summary>
          <label className="block">
            Scanner location (optional)
            <input
              className={inp}
              value={unit.location ?? ""}
              onChange={(e) => editUnit(unit.id, { location: e.target.value })}
            />
          </label>
          <label className="block">
            Configured serial
            <input
              className={inp}
              value={unit.serial ?? ""}
              onChange={(e) => setIdentifier(unit.id, "serial", e.target.value)}
            />
          </label>
          <label className="block">
            Configured system ID
            <input
              className={inp}
              value={unit.systemId ?? ""}
              onChange={(e) => setIdentifier(unit.id, "systemId", e.target.value)}
            />
          </label>
          <p className="break-all">Saved-copy root: QA Library / {unit.archiveRoot}</p>
          <p>
            Renaming does not move saved reports. Serial and system IDs distinguish same-model
            machines; names never establish physical identity.
          </p>
        </details>
        <Button
          variant="outline"
          onClick={() =>
            set({
              units: cfg.units.map((item) =>
                item.id === unit.id ? { ...item, retired: true } : item,
              ),
              sources: cfg.sources.filter((source) => source.unitId !== unit.id),
            })
          }
        >
          <Trash2 />
          Remove scanner
        </Button>
        <p className="text-xs text-muted-foreground">
          Remove takes effect on Save. Saved reports and history are retained.
        </p>
      </div>
    </section>
  );
}
