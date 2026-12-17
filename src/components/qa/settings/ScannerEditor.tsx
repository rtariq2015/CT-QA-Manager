import { Trash2 } from "lucide-react";
import { useConnection } from "@/components/qa/LiveLog";
import { Button } from "@/components/ui/button";
import { SCANNERS, type ScannerId } from "@/lib/qa-data";
import { folderCheck } from "@/lib/qa-logger";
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
  const {
    qa,
    draft,
    cfg,
    editorId,
    openEditor,
    addFolder,
    editUnit,
    set,
    setIdentifier,
    outcome,
    save,
    cancel,
  } = editor;
  const conn = useConnection();
  return (
    <section
      aria-label={`Scanner ${unit.name}`}
      data-unit-id={unit.id}
      className="space-y-3 rounded-lg border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">{unitDisplayName(unit, cfg.units)}</h3>
          <p className="text-xs text-muted-foreground">
            {SCANNERS.find((model) => model.id === unit.model)?.name ?? "Model not selected"} ·{" "}
            {(() => {
              const primary = cfg.sources.find((source) => source.unitId === unit.id);
              return primary
                ? (outcome(primary)?.message ??
                    (folderCheck(conn, primary)?.ok ? "Folder reachable" : "Not checked"))
                : "No folder";
            })()}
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
              onChange={(e) =>
                set({
                  units: cfg.units.map((item) =>
                    item.id === unit.id
                      ? {
                          ...item,
                          model: e.target.value as ScannerId,
                          provisional: false,
                        }
                      : item,
                  ),
                  sources: cfg.sources.map((source) =>
                    source.unitId === unit.id
                      ? { ...source, scanner: e.target.value as ScannerId }
                      : source,
                  ),
                })
              }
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
        {unit.provisional && (
          <div className="space-y-2 text-sm">
            <p>
              Confirm the physical scanner's model before intake. Unassigned historical reports
              remain in Review; choosing a model does not assign them.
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
        {folderRows(cfg.sources, conn.opened)
          .filter(({ source }) => source.unitId === unit.id)
          .slice(0, 1)
          .map((row) => (
            <FolderEditor
              key={row.source.id ?? cfg.sources.indexOf(row.source)}
              editor={editor}
              source={row.source}
              opened={Boolean(row.opened)}
              unitName={unit.name}
            />
          ))}
        <details className="space-y-2 text-sm">
          <summary>Advanced scanner details & additional folders</summary>
          {folderRows(cfg.sources, conn.opened)
            .filter(({ source }) => source.unitId === unit.id)
            .slice(1)
            .map((row) => (
              <FolderEditor
                key={row.source.id ?? cfg.sources.indexOf(row.source)}
                editor={editor}
                source={row.source}
                opened={Boolean(row.opened)}
                unitName={unit.name}
              />
            ))}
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
          <Button variant="outline" disabled={unit.provisional} onClick={() => addFolder(unit.id)}>
            Add another existing folder
          </Button>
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
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => void save()}
            disabled={!qa.settingsReady || qa.reloadRequired || draft.conflict}
          >
            Save all settings
          </Button>
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    </section>
  );
}
