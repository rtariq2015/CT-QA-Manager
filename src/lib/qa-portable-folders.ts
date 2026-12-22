import { desktop } from "./qa-desktop";
import { normalizeConfig, type UnitConfig } from "./qa-settings";

// Keep settings, the native snapshot and the scanner's binding revision together.
// A mismatch leaves the saved link intact. Native access checks refuse the old path.
export async function linkPortableFolders(
  config: UnitConfig,
  startup: boolean,
): Promise<UnitConfig> {
  const check = desktop()?.portableFolder;
  if (!check) return config;
  const sources = await Promise.all(
    config.sources.map(async (source) => {
      if (
        source.kind !== "local" ||
        !source.path ||
        source.enabled === false ||
        !config.units.some((u) => u.id === source.unitId && !u.retired && !u.provisional) ||
        (!startup && source.portableFolderId)
      )
        return source;
      const match = await check(source).catch(() => null);
      if (!match) return source;
      if (match.path === source.path) return { ...source, portableFolderId: match.id };
      if (
        !startup ||
        !source.portableFolderId ||
        match.id !== source.portableFolderId ||
        match.path.slice(2) !== source.path.trim().replaceAll("/", "\\").slice(2)
      )
        return source;
      return { ...source, path: match.path, bindingRevision: source.bindingRevision! + 1 };
    }),
  );
  try {
    return normalizeConfig({ ...config, sources });
  } catch {
    // A drive change can collide with another scanner. Keep both original bindings.
    return config;
  }
}
