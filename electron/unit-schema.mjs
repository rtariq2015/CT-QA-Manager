// Shared browser/native metadata contract. No filesystem, credentials or PDF data.
const models = new Set(["xcite", "flash", "edge", "drive"]);
const idPattern =
  /^(?:unit|source|mapping)-(?:[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/;
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fail = (message) => {
  throw new Error(message);
};
const text = (v, label) => (typeof v === "string" && v.trim() ? v : fail(`Invalid ${label}`));
const optional = (o, k) => o[k] === undefined || typeof o[k] === "string";
const keys = (v, allowed) => Object.keys(v).every((k) => allowed.includes(k));
const validId = (v, prefix) =>
  typeof v === "string" && v.startsWith(prefix + "-") && idPattern.test(v);
const headerModels = new Map([
  ["SOMATOM Drive", "drive"],
  ["SOMATOM Definition Flash", "flash"],
  ["SOMATOM Definition Edge", "edge"],
  ["SOMATOM X.cite", "xcite"],
]);
export const readHeaderModel = (value) =>
  typeof value === "string" ? headerModels.get(value.replace(/[ \t\u00a0]+/g, " ")) : undefined;
const headerRules = new Map();
for (const layout of ["vb", "va40"])
  for (const kind of ["model", "serial", "systemId"])
    headerRules.set(`${layout}.header.${kind === "systemId" ? "system-id" : kind}.v1`, {
      kind,
      footer: false,
    });
for (const kind of ["model", "serial", "systemId"])
  headerRules.set(`va40.footer.${kind === "systemId" ? "system-id" : kind}.v1`, {
    kind,
    footer: true,
  });
/** Legacy observations remain readable; only bounded supported-rule observations are new proof. */
export function validatePrintedIdentity(identity, scanner, pageCount) {
  if (!identity) return;
  const printed = identity.printed ?? [],
    observed = identity.modelEvidence ?? [];
  if (!Array.isArray(printed) || !Array.isArray(observed))
    fail("Invalid printed identity observations");
  const modern =
    identity.modelEvidence !== undefined ||
    identity.evidenceIncomplete !== undefined ||
    printed.some((e) => e?.ruleId !== undefined || e?.model !== undefined);
  if (modern && (printed.length > 64 || observed.length > 32))
    fail("Too many printed identity observations");
  if (modern && (!Number.isSafeInteger(pageCount) || pageCount < 1))
    fail(
      "Modern identity evidence requires a valid report page count; review the preserved report metadata",
    );
  if (identity.evidenceIncomplete !== undefined && typeof identity.evidenceIncomplete !== "boolean")
    fail("Invalid identity completeness flag");
  for (const e of [...printed, ...observed]) {
    if (
      !object(e) ||
      !["serial", "systemId", "model"].includes(e.kind) ||
      typeof e.value !== "string" ||
      !e.value ||
      !Number.isSafeInteger(e.page) ||
      e.page < 1
    )
      fail("Invalid printed unit evidence");
    if (e.ruleId === undefined && e.model === undefined && e.kind !== "model") continue;
    if (e.page > pageCount)
      fail(
        "Printed identity evidence references a page outside this report; preserved metadata needs review",
      );
    const rule = headerRules.get(e.ruleId);
    if (
      !keys(e, ["kind", "value", "page", "model", "ruleId"]) ||
      !rule ||
      rule.kind !== e.kind ||
      !models.has(e.model) ||
      e.page > 10000 ||
      e.value.length > 200 ||
      (e.kind === "model" ? /[\x00-\x08\x0a-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(e.value) ||
      (rule.footer && e.model !== "xcite") ||
      (e.kind === "model" && readHeaderModel(e.value) !== e.model)
    )
      fail("Unsupported or unbounded printed identity proof");
    if (scanner !== undefined && e.model !== scanner)
      fail("Printed scanner model observations conflict");
  }
  if (printed.some((e) => e.kind === "model") || observed.some((e) => e.kind !== "model"))
    fail("Invalid identity observation kind");
  if (identity.evidenceIncomplete)
    fail("Printed identity evidence is incomplete; no automatic decision");
}
const label = (v, empty = false) =>
  typeof v === "string" &&
  v.length <= 200 &&
  (empty || Boolean(v.trim())) &&
  !/[\x00-\x1f\x7f]/.test(v);
/** A single component, with the entire immutable unit key retained. */
export function archiveRootFor(unitId, naming) {
  if (
    !validId(unitId, "unit") ||
    !object(naming) ||
    !keys(naming, ["version", "nameAtCreation", "locationAtCreation"]) ||
    naming.version !== 1 ||
    !label(naming.nameAtCreation) ||
    (naming.locationAtCreation !== undefined && !label(naming.locationAtCreation, true))
  )
    fail("Invalid archive naming snapshot");
  const clean = (v) => {
    let s = v
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!s) s = "Scanner";
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = "Scanner-" + s;
    return s;
  };
  const suffix = unitId.slice(5),
    prefix = [naming.nameAtCreation, naming.locationAtCreation]
      .filter(Boolean)
      .map(clean)
      .join("--");
  const safePrefix = prefix.startsWith("_") ? "Scanner-" + prefix : prefix;
  return safePrefix.slice(0, 121 - suffix.length - 2).replace(/-+$/, "") + "--" + suffix;
}
const isoTime = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
function mappingRows(rows, byId) {
  if (!Array.isArray(rows)) fail("Invalid identifier mappings");
  const ids = new Set(),
    revisions = new Set();
  return rows.map((m) => {
    const unit = object(m) && byId.get(m.unitId),
      p = m?.provenance;
    if (
      !object(m) ||
      !keys(m, ["id", "revision", "unitId", "model", "kind", "value", "status", "provenance"]) ||
      !validId(m.id, "mapping") ||
      ids.has(m.id) ||
      !unit ||
      !Number.isSafeInteger(m.revision) ||
      m.revision < 1 ||
      (m.model !== unit.model &&
        !(m.model === undefined && p?.kind === "legacy-configured") &&
        m.status !== "retired") ||
      (!models.has(m.model) && !(m.model === undefined && p?.kind === "legacy-configured")) ||
      !["serial", "systemId"].includes(m.kind) ||
      !label(m.value, true) ||
      !m.value.length ||
      !["active", "retired"].includes(m.status) ||
      !object(p)
    )
      fail("Invalid or dangling identifier mapping");
    if (p.kind === "legacy-configured") {
      if (!keys(p, ["kind"])) fail("Invalid legacy mapping provenance");
    } else if (p.kind === "operator-entered") {
      if (!keys(p, ["kind", "confirmedAt"]) || !isoTime(p.confirmedAt))
        fail("Invalid operator mapping provenance");
    } else if (p.kind === "printed-confirmed") {
      if (
        !keys(p, ["kind", "confirmedAt", "contentDigest", "page", "ruleId"]) ||
        !isoTime(p.confirmedAt) ||
        typeof p.contentDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(p.contentDigest) ||
        !Number.isSafeInteger(p.page) ||
        p.page < 1 ||
        p.page > 10000 ||
        typeof p.ruleId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(p.ruleId)
      )
        fail("Invalid printed mapping provenance");
    } else fail("Unknown identifier mapping provenance");
    ids.add(m.id);
    const revisionKey = JSON.stringify([m.unitId, m.kind, m.revision]);
    if (revisions.has(revisionKey)) fail("Duplicate identifier mapping revision");
    revisions.add(revisionKey);
    return { ...m, provenance: { ...p } };
  });
}
/** Derived compatibility values are absent when active records disagree. */
export function identifierAliases(unit, mappings) {
  const aliases = {};
  for (const kind of ["serial", "systemId"]) {
    const values = new Set(
      mappings
        .filter((m) => m.unitId === unit.id && m.status === "active" && m.kind === kind)
        .map((m) => m.value),
    );
    if (values.size === 1) aliases[kind] = [...values][0];
  }
  return aliases;
}
/** Root/model checks also run natively; source revisions and snapshots are immutable evidence. */
export function validateUnitTransition(previous, next) {
  for (const old of previous.units) {
    const unit = next.units.find((u) => u.id === old.id);
    if (
      unit &&
      ((!old.provisional && unit.model !== old.model) ||
        unit.archiveRoot !== old.archiveRoot ||
        Boolean(unit.archiveNaming) !== Boolean(old.archiveNaming) ||
        ["version", "nameAtCreation", "locationAtCreation"].some(
          (k) => unit.archiveNaming?.[k] !== old.archiveNaming?.[k],
        ))
    )
      fail("A scanner's model, archive root and naming snapshot are immutable");
  }
  for (const old of previous.identifierMappings ?? []) {
    const current = next.identifierMappings?.find((m) => m.id === old.id);
    if (
      current &&
      ["revision", "unitId", "model", "kind", "value"].some((k) => current[k] !== old[k])
    )
      fail("Identifier mapping evidence is immutable");
    if (
      current &&
      [...new Set([...Object.keys(old.provenance), ...Object.keys(current.provenance)])].some(
        (k) => old.provenance[k] !== current.provenance[k],
      )
    )
      fail("Identifier mapping provenance is immutable");
  }
}
// SHA-256 for deterministic migration IDs; verified against standard vectors in tests.
export function sha256(value) {
  const bytes = new TextEncoder().encode(value),
    length = bytes.length;
  const padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[length] = 128;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
  view.setUint32(padded.length - 4, length * 8);
  const primes = [];
  for (let n = 2; primes.length < 64; n++) {
    if (!primes.some((p) => p * p <= n && n % p === 0)) primes.push(n);
  }
  const h = primes.slice(0, 8).map((p) => ((Math.sqrt(p) % 1) * 0x100000000) >>> 0);
  const k = primes.map((p) => ((Math.cbrt(p) % 1) * 0x100000000) >>> 0);
  const ro = (n, b) => (n >>> b) | (n << (32 - b)),
    w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + 4 * i);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15],
        y = w[i - 2];
      w[i] =
        (w[i - 16] +
          (ro(x, 7) ^ ro(x, 18) ^ (x >>> 3)) +
          w[i - 7] +
          (ro(y, 17) ^ ro(y, 19) ^ (y >>> 10))) >>>
        0;
    }
    let [a, b, c, d, e, f, g, j] = h;
    for (let i = 0; i < 64; i++) {
      const t = (j + (ro(e, 6) ^ ro(e, 11) ^ ro(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) >>> 0;
      const u = ((ro(a, 2) ^ ro(a, 13) ^ ro(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      j = g;
      g = f;
      f = e;
      e = (d + t) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t + u) >>> 0;
    }
    [a, b, c, d, e, f, g, j].forEach((v, i) => {
      h[i] = (h[i] + v) >>> 0;
    });
  }
  return h.map((n) => n.toString(16).padStart(8, "0")).join("");
}
export function folderPathKey(path) {
  const raw = text(path, "folder path");
  const windows = /^(?:[A-Za-z]:|\\\\|\/\/)/.test(raw.trim());
  const value = windows ? raw.trim().replaceAll("\\", "/").toLowerCase() : raw;
  const root =
    windows && value.startsWith("//")
      ? "//"
      : value.startsWith("/")
        ? "/"
        : /^[a-z]:\//.test(value)
          ? value.slice(0, 3)
          : "";
  const parts = [];
  for (const part of value.slice(root.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !root) parts.push(part);
  }
  return root + parts.join("/");
}
export function folderPathsOverlap(a, b) {
  const left = folderPathKey(a),
    right = folderPathKey(b);
  return (
    left === right ||
    left.startsWith(right.endsWith("/") ? right : right + "/") ||
    right.startsWith(left.endsWith("/") ? left : left + "/")
  );
}
function sourceRow(row) {
  if (
    !object(row) ||
    !keys(row, [
      "id",
      "unitId",
      "bindingRevision",
      "portableFolderId",
      "name",
      "path",
      "scanner",
      "user",
      "kind",
      "credentialTarget",
      "enabled",
      "kindMode",
    ]) ||
    (row.kindMode !== undefined && !["auto", "manual"].includes(row.kindMode)) ||
    (row.enabled !== undefined && typeof row.enabled !== "boolean") ||
    typeof row.name !== "string" ||
    !row.name.trim() ||
    typeof row.path !== "string" ||
    !optional(row, "user") ||
    (row.portableFolderId !== undefined &&
      (row.kind !== "local" ||
        typeof row.portableFolderId !== "string" ||
        !/^[a-f0-9]{64}$/.test(row.portableFolderId))) ||
    !optional(row, "credentialTarget") ||
    (row.scanner !== undefined && !models.has(row.scanner)) ||
    (row.kind !== undefined && !["local", "network"].includes(row.kind))
  )
    fail("Invalid scanner folder");
  return { ...row };
}
const legacyNames = new Map([
  ["ctxcitenew", "xcite"],
  ["xcitenew", "xcite"],
  ["exciteed", "xcite"],
  ["mdpbuildingdrive", "drive"],
  ["mdpbuilding", "drive"],
]);
for (const [id, name, model] of [
  ["xcite", "X.cite", "SOMATOM X.cite"],
  ["flash", "Flash", "SOMATOM Definition Flash"],
  ["edge", "Edge", "SOMATOM Definition Edge"],
  ["drive", "Drive", "SOMATOM Drive"],
])
  for (const label of [name, `CT ${name}`, model, model.replace(/^SOMATOM /, "")])
    legacyNames.set(label.toLowerCase().replace(/[^a-z0-9]/g, ""), id);
export function inferLegacyModel(source) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const leaf =
    source.path
      .trim()
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? "";
  const a = legacyNames.get(norm(source.name)),
    b = legacyNames.get(norm(leaf));
  return a && b && a !== b ? undefined : (a ?? b);
}
export function validateConfig(raw) {
  if (
    !object(raw) ||
    !keys(raw, [
      "schemaVersion",
      "units",
      "sources",
      "assignments",
      "identifierMappings",
      "dueDay",
      "days",
      "sync",
    ]) ||
    !Array.isArray(raw.sources)
  )
    fail("Settings must contain a scanner folder list");
  if (
    !Number.isInteger(raw.dueDay) ||
    raw.dueDay < 1 ||
    raw.dueDay > 28 ||
    !["every", "weekdays"].includes(raw.days) ||
    !["string", "number"].includes(typeof raw.sync) ||
    !["launch", "1", "5", "10", "15", "30", "60"].includes(String(raw.sync))
  )
    fail("Invalid QA schedule");
  if (raw.schemaVersion !== undefined && ![2, 3].includes(raw.schemaVersion))
    fail("Unsupported settings version");
  if (raw.schemaVersion !== 3 && Object.hasOwn(raw, "identifierMappings"))
    fail("Identifier mappings require settings schemaVersion 3");
  const sources = raw.sources.map(sourceRow).map((s) => ({
    ...s,
    kind: s.kind ?? (/^(?:[a-z]:[\\/]|\/)/i.test(s.path.trim()) ? "local" : "network"),
  }));
  if (raw.schemaVersion === undefined) {
    if (
      Object.hasOwn(raw, "units") ||
      Object.hasOwn(raw, "assignments") ||
      sources.some((s) => ["id", "unitId", "bindingRevision"].some((k) => Object.hasOwn(s, k)))
    )
      fail("Physical identity fields require settings schemaVersion 2");
    const snapshot = JSON.stringify(
      sources.map((s) => [s.name, s.path, s.scanner ?? null, s.kind ?? null, s.user || null]),
    );
    const units = sources.map((s, i) => ({
      id: "unit-" + sha256(`ctqa:units:v1:${snapshot}:${i}`),
      name: s.name,
      ...(s.scanner ? { model: s.scanner } : {}),
      archiveRoot: "Unit-" + sha256(`ctqa:units:v1:${snapshot}:${i}`),
      provisional: true,
    }));
    const migrated = sources.map((s, i) => ({
      ...s,
      id: "source-" + sha256(`ctqa:sources:v1:${snapshot}:${i}`),
      unitId: units[i].id,
      bindingRevision: 1,
      ...(s.credentialTarget !== undefined
        ? {}
        : { credentialTarget: s.kind === "network" ? `CTQA:${s.name}` : "" }),
    }));
    return validateConfig({
      schemaVersion: 2,
      sources: migrated,
      units,
      assignments: {},
      dueDay: raw.dueDay,
      days: raw.days,
      sync: String(raw.sync),
    });
  }
  if (!Array.isArray(raw.units) || !object(raw.assignments))
    fail("Invalid physical scanner registry");
  const ids = new Set(),
    roots = new Set(),
    colors = new Set();
  const units = raw.units.map((u) => {
    if (
      !object(u) ||
      !keys(u, [
        "id",
        "name",
        "model",
        "archiveRoot",
        "serial",
        "systemId",
        "provisional",
        "retired",
        ...(raw.schemaVersion === 3
          ? ["location", "archiveNaming", "color", "dailyPlan", "dailyHistory"]
          : []),
      ]) ||
      !validId(u.id, "unit") ||
      ids.has(u.id) ||
      typeof u.name !== "string" ||
      !label(u.name) ||
      (u.location !== undefined && !label(u.location, true)) ||
      (u.model !== undefined && !models.has(u.model)) ||
      (!u.model && u.provisional !== true) ||
      !optional(u, "serial") ||
      !optional(u, "systemId") ||
      (u.retired !== undefined && typeof u.retired !== "boolean") ||
      (u.provisional !== undefined && typeof u.provisional !== "boolean")
    )
      fail("Invalid or duplicate scanner unit");
    if (
      typeof u.archiveRoot !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,120}$/.test(u.archiveRoot) ||
      roots.has(u.archiveRoot.toLowerCase()) ||
      (u.archiveNaming === undefined
        ? u.archiveRoot !== "Unit-" + u.id.slice(5)
        : u.archiveRoot !== archiveRootFor(u.id, u.archiveNaming))
    )
      fail("Unsafe or duplicate archive root");
    if (u.dailyHistory !== undefined) {
      const history = u.dailyHistory;
      if (
        !Array.isArray(history) ||
        history.length > 36600 ||
        history.some(
          (entry, i) =>
            !object(entry) ||
            Object.keys(entry).some((k) => !["before", "mode"].includes(k)) ||
            !["every", "weekdays", "weekends", "off"].includes(entry.mode) ||
            typeof entry.before !== "string" ||
            !/^\d{4}-\d{2}-\d{2}$/.test(entry.before) ||
            !Number.isFinite(Date.parse(entry.before)) ||
            new Date(entry.before).toISOString().slice(0, 10) !== entry.before ||
            (i > 0 && entry.before <= history[i - 1].before),
        )
      )
        fail("Invalid scanner schedule history");
    }
    if (u.dailyPlan !== undefined) {
      const p = u.dailyPlan;
      if (
        !object(p) ||
        Object.keys(p).some((k) => !["mode", "excluded"].includes(k)) ||
        !["default", "every", "weekdays", "weekends", "off"].includes(p.mode) ||
        !Array.isArray(p.excluded) ||
        p.excluded.length > 366 ||
        new Set(p.excluded).size !== p.excluded.length ||
        p.excluded.some(
          (day) =>
            typeof day !== "string" ||
            !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
            !Number.isFinite(Date.parse(day)) ||
            new Date(day).toISOString().slice(0, 10) !== day,
        )
      )
        fail("Invalid scanner schedule");
    }
    if (u.color !== undefined) {
      if (
        typeof u.color !== "string" ||
        !/^#[0-9a-f]{6}$/i.test(u.color) ||
        colors.has(u.color.toLowerCase())
      )
        fail("Invalid or duplicate scanner color");
      colors.add(u.color.toLowerCase());
    }
    ids.add(u.id);
    roots.add(u.archiveRoot.toLowerCase());
    return { ...u, ...(u.archiveNaming ? { archiveNaming: { ...u.archiveNaming } } : {}) };
  });
  const byId = new Map(units.map((u) => [u.id, u])),
    sourceIds = new Set(),
    owners = new Map();
  for (const s of sources) {
    const unit = byId.get(s.unitId);
    if (
      !validId(s.id, "source") ||
      sourceIds.has(s.id) ||
      !unit ||
      !Number.isSafeInteger(s.bindingRevision) ||
      s.bindingRevision < 1 ||
      s.scanner !== unit.model
    )
      fail("Invalid, duplicate or dangling source binding");
    sourceIds.add(s.id);
    if (s.path.trim()) {
      for (const [otherPath, otherUnit] of owners) {
        if (
          otherUnit !== s.unitId &&
          folderPathsOverlap(s.path, otherPath) &&
          !(unit.provisional && byId.get(otherUnit)?.provisional)
        )
          fail("Folder overlaps another physical scanner's folder");
      }
      owners.set(s.path, s.unitId);
    }
  }
  const assignments = Object.create(null);
  for (const [reportId, a] of Object.entries(raw.assignments)) {
    if (
      !object(a) ||
      !keys(a, ["unitId", "model", "basis"]) ||
      !models.has(a.model) ||
      a.basis !== "operator" ||
      !byId.has(a.unitId) ||
      byId.get(a.unitId).provisional ||
      byId.get(a.unitId).model !== a.model
    )
      fail("Invalid or dangling report identity decision");
    Object.defineProperty(assignments, reportId, {
      value: { unitId: a.unitId, model: a.model, basis: "operator" },
      enumerable: true,
    });
  }
  const identifierMappings = mappingRows(
    raw.schemaVersion === 2
      ? units.flatMap((u) =>
          ["serial", "systemId"]
            .filter((kind) => u[kind])
            .map((kind) => ({
              id: "mapping-" + sha256(JSON.stringify(["ctqa:v2:configured", u.id, kind, u[kind]])),
              revision: 1,
              unitId: u.id,
              ...(u.model ? { model: u.model } : {}),
              kind,
              value: u[kind],
              status: "active",
              provenance: { kind: "legacy-configured" },
            })),
        )
      : raw.identifierMappings,
    byId,
  );
  const projectedUnits = units.map((u) => {
    const aliases = identifierAliases(u, identifierMappings);
    if (raw.schemaVersion === 3)
      for (const kind of ["serial", "systemId"])
        if (
          u[kind] !== undefined &&
          u[kind] !== aliases[kind] &&
          !(u[kind] === "" && aliases[kind] === undefined)
        )
          fail("Identifier compatibility value conflicts with authoritative mappings");
    const { serial, systemId, ...metadata } = u;
    return {
      ...metadata,
      ...(serial === "" ? { serial } : {}),
      ...(systemId === "" ? { systemId } : {}),
      ...aliases,
    };
  });
  return {
    schemaVersion: 3,
    units: projectedUnits,
    identifierMappings,
    sources,
    assignments,
    dueDay: raw.dueDay,
    days: raw.days,
    sync: String(raw.sync),
  };
}
export function fromSettingsJson(textValue) {
  const raw = JSON.parse(textValue.trim());
  if (
    !object(raw) ||
    !keys(raw, [
      "SchemaVersion",
      "ScannerUnits",
      "ReportAssignments",
      "IdentifierMappings",
      "Sources",
      "MonthlyDueDay",
      "DailySchedule",
      "SyncMinutes",
    ]) ||
    !Array.isArray(raw.Sources)
  )
    fail("Settings.json must contain a Sources list");
  const schemaVersion = raw.SchemaVersion;
  if (
    schemaVersion === undefined &&
    (Object.hasOwn(raw, "ScannerUnits") ||
      Object.hasOwn(raw, "ReportAssignments") ||
      Object.hasOwn(raw, "IdentifierMappings") ||
      raw.Sources.some(
        (s) => object(s) && ["Id", "UnitId", "BindingRevision"].some((k) => Object.hasOwn(s, k)),
      ))
  )
    fail("Physical identity fields require Settings.json SchemaVersion 2");
  const sources = raw.Sources.map((s) => {
    if (
      !object(s) ||
      !keys(s, [
        "Id",
        "UnitId",
        "BindingRevision",
        "PortableFolderId",
        "Name",
        "Path",
        "Scanner",
        "Type",
        "Username",
        "StoredUsername",
        "CredentialTarget",
        "Enabled",
        "KindMode",
      ]) ||
      !["Local", "Network"].includes(s.Type) ||
      !optional(s, "Username") ||
      !optional(s, "StoredUsername")
    )
      fail("Invalid scanner folder");
    const model =
      s.Scanner ??
      (schemaVersion === undefined && typeof s.Name === "string" && typeof s.Path === "string"
        ? inferLegacyModel({ name: s.Name, path: s.Path })
        : undefined);
    return {
      ...(s.PortableFolderId !== undefined ? { portableFolderId: s.PortableFolderId } : {}),
      ...(s.KindMode !== undefined ? { kindMode: s.KindMode } : {}),
      ...(s.Enabled !== undefined ? { enabled: s.Enabled } : {}),
      name: s.Name,
      path: s.Path,
      ...(model !== undefined ? { scanner: model } : {}),
      kind: s.Type === "Local" ? "local" : "network",
      ...((s.StoredUsername ?? s.Username) ? { user: s.StoredUsername ?? s.Username } : {}),
      ...([2, 3].includes(schemaVersion)
        ? { id: s.Id, unitId: s.UnitId, bindingRevision: s.BindingRevision }
        : {}),
      ...(s.CredentialTarget !== undefined ? { credentialTarget: s.CredentialTarget } : {}),
    };
  });
  return validateConfig({
    ...(schemaVersion === undefined ? {} : { schemaVersion }),
    sources,
    ...([2, 3].includes(schemaVersion)
      ? { units: raw.ScannerUnits, assignments: raw.ReportAssignments }
      : {}),
    ...(Object.hasOwn(raw, "IdentifierMappings")
      ? { identifierMappings: raw.IdentifierMappings }
      : {}),
    dueDay: raw.MonthlyDueDay,
    days: raw.DailySchedule,
    sync: raw.SyncMinutes,
  });
}
export function toSettingsJson(value) {
  const c = validateConfig(value);
  return JSON.stringify(
    {
      SchemaVersion: 3,
      ScannerUnits: c.units.map(({ serial, systemId, ...u }) => ({
        ...u,
        ...(serial === "" ? { serial } : {}),
        ...(systemId === "" ? { systemId } : {}),
      })),
      ReportAssignments: c.assignments,
      IdentifierMappings: c.identifierMappings,
      Sources: c.sources.map((s) => ({
        ...(s.kindMode !== undefined ? { KindMode: s.kindMode } : {}),
        ...(s.enabled !== undefined ? { Enabled: s.enabled } : {}),
        Id: s.id,
        UnitId: s.unitId,
        BindingRevision: s.bindingRevision,
        ...(s.portableFolderId ? { PortableFolderId: s.portableFolderId } : {}),
        Name: s.name,
        Path: s.path,
        Scanner: s.scanner,
        Type: s.kind === "local" ? "Local" : "Network",
        Username: s.kind === "local" ? "" : (s.user ?? ""),
        ...(s.kind === "local" && s.user ? { StoredUsername: s.user } : {}),
        CredentialTarget: s.credentialTarget ?? "",
      })),
      MonthlyDueDay: c.dueDay,
      DailySchedule: c.days,
      SyncMinutes: c.sync,
    },
    null,
    2,
  );
}

/** Explicit decisions can resolve missing/duplicate IDs, never contradict printed identifiers. */
export function validateAssignmentEvidence(report, unit, units, mappings) {
  validatePrintedIdentity(report.identity, report.scanner, report.pages);
  if (!unit || unit.model !== report.scanner)
    fail("Identity decision conflicts with printed model");
  const printed = report.identity?.printed ?? [];
  if (!Array.isArray(printed)) fail("Invalid printed unit evidence");
  const seen = new Map();
  const known = (u, kind) =>
    mappings
      ? mappings
          .filter(
            (m) =>
              m.status === "active" &&
              m.unitId === u.id &&
              m.kind === kind &&
              m.model === report.scanner,
          )
          .map((m) => m.value)
      : u[kind]
        ? [u[kind]]
        : [];
  for (const evidence of printed) {
    if (
      !evidence ||
      !["serial", "systemId"].includes(evidence.kind) ||
      typeof evidence.value !== "string" ||
      !evidence.value ||
      !Number.isInteger(evidence.page) ||
      evidence.page < 1
    )
      fail("Invalid printed unit evidence");
    const previous = seen.get(evidence.kind);
    if (previous && previous !== evidence.value)
      fail("Printed unit identifiers conflict; no assignment made");
    seen.set(evidence.kind, evidence.value);
    if (known(unit, evidence.kind).length && !known(unit, evidence.kind).includes(evidence.value))
      fail("Selected scanner contradicts printed unit identifier");
    if (
      units.some(
        (other) =>
          other.id !== unit.id &&
          other.model === report.scanner &&
          known(other, evidence.kind).includes(evidence.value),
      ) &&
      !known(unit, evidence.kind).includes(evidence.value)
    )
      fail("Printed identifier belongs to a different configured scanner");
  }
}
