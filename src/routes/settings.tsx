import { requestFolderRefresh } from "@/components/qa/settings/connection";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { ScannerEditor } from "@/components/qa/settings/ScannerEditor";
import { SettingsTabs } from "@/components/qa/settings/SettingsTabs";
import { useSettingsEditor } from "@/components/qa/settings/useSettingsEditor";
import { PageHeader } from "@/components/qa/ui";
import { Button } from "@/components/ui/button";
import { unitDisplayName } from "@/lib/qa-unit-name";

export const Route = createFileRoute("/settings")({
  head: () => ({
    meta: [
      { title: "Settings — CT QA Manager" },
      {
        name: "description",
        content:
          "Set the scanner folders (local or network), monthly due day and sync schedule for CT QA reports.",
      },
      { property: "og:title", content: "Settings — CT QA Manager" },
      {
        property: "og:description",
        content: "Scanner folders, local or network, and QA schedule.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Settings,
});

function Settings() {
  const editor = useSettingsEditor();
  const { qa, draft, cfg, isDesktop, saving, draftError, addScanner, save, cancel } = editor;
  return (
    <div className="qa-page">
      <div className="sticky top-0 z-10 bg-background py-2">
        <PageHeader eyebrow="Settings" title="Settings">
          {(!isDesktop || draft.dirty || saving || qa.reloadRequired || draft.conflict) && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
              <Button
                variant={draft.dirty ? "default" : "outline"}
                disabled={!qa.settingsReady || qa.reloadRequired || saving || draft.conflict}
                onClick={() => void save()}
              >
                {editor.setup.progress ? "Checking folder…" : saving ? "Saving…" : "Save"}
              </Button>
              <Button variant="outline" disabled={saving} onClick={cancel}>
                Cancel changes
              </Button>
            </div>
          )}
        </PageHeader>
        {editor.setup.progress && (
          <div className="flex items-center gap-3">
            <span role="status">{editor.setup.progress}</span>
            <Button variant="outline" onClick={editor.setup.stopPreview}>
              Stop model check
            </Button>
          </div>
        )}
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm">
          {isDesktop
            ? "Connect All can reconnect remembered scanner drives and scan for reports. Connect & Save checks access and saves your changes."
            : "Add a scanner, detect its model from a QA PDF, then choose its report folders."}
        </p>
        <Button
          variant="outline"
          onClick={() => {
            const tabs = document.getElementById("backup-recovery");
            tabs
              ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
              ?.focus({ preventScroll: true });
            tabs?.scrollIntoView({ block: "start" });
          }}
        >
          General settings, backup &amp; tools ↓
        </Button>
      </div>
      {!isDesktop && (
        <Link to="/folders" className="text-sm underline">
          Choose report folders for this browser session
        </Link>
      )}
      {qa.startupError && (
        <p role="alert">
          Folder/settings recovery is paused. Pending edits are retained. Do not delete folders or
          recovery files; resolve recovery before saving again.
        </p>
      )}
      {draft.dirty && <p role="status">Unsaved settings changes</p>}
      {draft.conflict && (
        <p role="alert">
          Settings changed elsewhere; pending edits were retained. Cancel discards edits only and
          does not reload the provider. Reload the app if saving is paused.
        </p>
      )}
      {qa.reloadRequired && (
        <p role="alert">
          Reload required before saving. Cancel cannot restore saving or scanning. A user-chosen
          reload discards unsaved edits; nothing will reload automatically.
        </p>
      )}
      {draftError && <p role="alert">{draftError}</p>}
      <fieldset disabled={saving || !qa.settingsReady} className="min-w-0">
        <section aria-label="Scanners" className="mb-5 space-y-3">
          <div className="flex flex-wrap gap-2 items-center justify-between">
            <h2 className="font-semibold">Scanners</h2>
            <div className="flex flex-wrap gap-2">
              {isDesktop && (
                <Button
                  variant="outline"
                  disabled={draft.dirty || qa.reloadRequired}
                  onClick={requestFolderRefresh}
                >
                  Connect All
                </Button>
              )}
              <Button onClick={addScanner}>
                <Plus />
                Add scanner
              </Button>
            </div>
          </div>
          <div className="qa-scanner-grid">
            {cfg.units
              .filter((unit) => !unit.retired)
              .map((unit) => (
                <ScannerEditor key={unit.id} editor={editor} unit={unit} />
              ))}
          </div>
          {cfg.units.some((unit) => unit.retired) && (
            <details>
              <summary>Retired scanner history</summary>
              {cfg.units
                .filter((unit) => unit.retired)
                .map((unit) => (
                  <p key={unit.id}>{unitDisplayName(unit, cfg.units)} — saved reports retained</p>
                ))}
              <Link to="/reports" className="underline">
                View historical reports
              </Link>
            </details>
          )}
        </section>
        <SettingsTabs editor={editor} />
      </fieldset>
    </div>
  );
}
