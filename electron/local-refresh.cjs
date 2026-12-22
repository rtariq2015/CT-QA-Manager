const fs = require("node:fs");
const path = require("node:path");

// A notification is only a hint. The ordinary scan must revalidate the saved
// scanner, path, file identity, and contents before anything can be imported.
function createLocalRefresh(watch = fs.watch) {
  const rows = new Map();
  function inside(folder, file) {
    const relative = path.relative(folder, file);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
  }
  function stop(id) {
    const row = rows.get(id);
    if (!row) return;
    rows.delete(id);
    clearTimeout(row.timer);
    row.handle.close();
  }
  function eligible(config, source) {
    return (
      config?.sync !== "launch" &&
      source?.kind === "local" &&
      source.enabled !== false &&
      config.units.some((u) => u.id === source.unitId && !u.retired && !u.provisional)
    );
  }
  function reconcile(config) {
    for (const [id, row] of rows) {
      const source = config?.sources.find((s) => s.id === id);
      if (
        !eligible(config, source) ||
        source.bindingRevision !== row.revision ||
        source.path !== row.path ||
        source.unitId !== row.unitId
      )
        stop(id);
    }
  }
  function observe(owner, config, id, archive, notify) {
    const source = config.sources.find((s) => s.id === id);
    if (!eligible(config, source)) return;
    const previous = rows.get(id);
    const hints = previous && previous.owner === owner && previous.path === source.path &&
      previous.revision === source.bindingRevision && previous.unitId === source.unitId
      ? previous.changes : undefined;
    // Replace the handle at each scan in case the drive was remounted.
    stop(id);
    const root = source.path.trim();
    const row = {
      changes: new Set(),
      owner,
      revision: source.bindingRevision,
      path: source.path,
      unitId: source.unitId,
    };
    const send = (available) => {
      try {
        notify(id, row.revision, available);
      } catch {
        if (rows.get(id) === row) stop(id);
      }
    };
    try {
      row.handle = watch(root, { recursive: true, persistent: false }, (event, name) => {
        if (rows.get(id) !== row) return;
        // A moved directory can contain multiple PDFs. Ignore unrelated writes
        // and the app's own archive if the user configured a drive root.
        if (name) {
          const file = path.resolve(root, name);
          if (inside(archive, file) || inside(path.join(path.dirname(archive), "QA State"), file))
            return;
          if (event !== "rename" && !/\.pdf$/i.test(name)) return;
          if (inside(root, file) && row.changes.size < 512)
            row.changes.add(path.relative(root, file).toLowerCase());
        }
        clearTimeout(row.timer);
        row.timer = setTimeout(() => {
          if (rows.get(id) === row) send(true);
        }, 2000);
      });
      rows.set(id, row);
      row.handle.on("error", () => {
        if (rows.get(id) !== row) return;
        stop(id);
        send(false);
      });
    } catch {
      stop(id);
      send(false);
    }
    return hints;
  }
  function dispose(owner) {
    for (const [id, row] of rows) if (row.owner === owner) stop(id);
  }
  return { observe, reconcile, dispose };
}
module.exports = { createLocalRefresh };
