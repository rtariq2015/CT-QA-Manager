// Pure portable metadata contract. No filesystem, network, permissions or restore execution.
import {
  sha256,
  validateConfig,
  validatePrintedIdentity,
  validateAssignmentEvidence,
} from "./unit-schema.mjs";

export const SNAPSHOT_LIMITS = Object.freeze({
  reports: 1000,
  inbox: 1000,
  members: 4096,
  metadata: 8 * 1024 * 1024,
  payload: 32 * 1024 * 1024,
  totalPayload: 256 * 1024 * 1024,
  depth: 32,
  inboxMetadata: 64 * 1024,
  inboxAck: 1024,
});
export class SnapshotError extends Error {
  constructor(code) {
    super(code);
    this.name = "SnapshotError";
    this.code = code;
  }
}
export const rejectSnapshot = (code = "SCHEMA_INVALID") => {
  throw new SnapshotError(code);
};
const check = (condition, code) => {
  if (!condition) rejectSnapshot(code);
};
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.hasOwn(o, k);
const keys = (v, required, optional = []) =>
  check(
    record(v) &&
      required.every((k) => own(v, k)) &&
      Object.keys(v).every((k) => required.includes(k) || optional.includes(k)),
  );
const list = (v, max) => check(Array.isArray(v) && v.length <= max, "RESOURCE_LIMIT");
const control = (v) => {
  for (let i = 0; i < v.length; i++)
    if (v.charCodeAt(i) < 32 || v.charCodeAt(i) === 127) return true;
  return false;
};
const text = (v, max = 4096, empty = false) =>
  check(typeof v === "string" && (empty || v.length > 0) && v.length <= max && !control(v));
const integer = (v, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  check(Number.isSafeInteger(v) && v >= min && v <= max);
const hex = (v) => check(typeof v === "string" && /^[a-f0-9]{64}$/.test(v));
const enumeration = (v, values) => check(values.includes(v));
const optional = (o, k, validate) => {
  if (own(o, k)) validate(o[k]);
};
const models = ["xcite", "drive", "flash", "edge"],
  types = ["Daily", "Monthly", "Other"],
  statuses = ["OK", "NOT OK", "Aborted", "Not available"];
const bool = (v) => check(typeof v === "boolean");
const finite = (v) => check(typeof v === "number" && Number.isFinite(v));
function iso(v) {
  text(v, 24);
  check(
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().replace(".000Z", "Z") === v.replace(".000Z", "Z"),
  );
}
function timestamp(date, time) {
  text(date, 10);
  text(time, 8);
  check(/^\d{4}-\d\d-\d\d$/.test(date) && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time));
  check(
    Number.isFinite(Date.parse(date + "T00:00:00Z")) &&
      new Date(date + "T00:00:00Z").toISOString().slice(0, 10) === date,
  );
}
function unique(items, key = (v) => v, code = "DUPLICATE_ID") {
  const seen = new Set();
  for (const item of items) {
    const id = key(item);
    check(!seen.has(id), code);
    seen.add(id);
  }
}
function shared(action) {
  try {
    return action();
  } catch {
    rejectSnapshot("SCHEMA_INVALID");
  }
}
function utf8Length(v, limit = SNAPSHOT_LIMITS.metadata) {
  let bytes = 0;
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c < 128) bytes++;
    else if (c < 2048) bytes += 2;
    else if (
      c >= 0xd800 &&
      c <= 0xdbff &&
      v.charCodeAt(i + 1) >= 0xdc00 &&
      v.charCodeAt(i + 1) <= 0xdfff
    ) {
      bytes += 4;
      i++;
    } else bytes += 3;
    check(bytes <= limit, "METADATA_LIMIT");
  }
  return bytes;
}

/** Reject over-bound/deep/duplicate-key JSON before JSON.parse allocates its object graph. */
export function boundedSnapshotJson(textValue, limit = SNAPSHOT_LIMITS.metadata) {
  check(typeof textValue === "string" && textValue.length <= limit, "METADATA_LIMIT");
  utf8Length(textValue, limit);
  let i = 0;
  const space = () => {
    while (/[\t\r\n ]/.test(textValue[i] ?? "!")) i++;
  };
  function string() {
    const start = i++;
    while (i < textValue.length) {
      const c = textValue[i++];
      if (c === '"') {
        try {
          return JSON.parse(textValue.slice(start, i));
        } catch {
          rejectSnapshot("INVALID_JSON");
        }
      }
      if (c === "\\") i++;
    }
    rejectSnapshot("INVALID_JSON");
  }
  function value(depth) {
    check(depth <= SNAPSHOT_LIMITS.depth, "DEPTH_LIMIT");
    space();
    const c = textValue[i];
    if (c === '"') {
      string();
      return;
    }
    if (c === "{" || c === "[") {
      const object = c === "{",
        end = object ? "}" : "]",
        seen = new Set();
      i++;
      space();
      if (textValue[i] === end) {
        i++;
        return;
      }
      while (i < textValue.length) {
        if (object) {
          check(textValue[i] === '"', "INVALID_JSON");
          const k = string();
          check(!seen.has(k), "DUPLICATE_FIELD");
          seen.add(k);
          space();
          check(textValue[i++] === ":", "INVALID_JSON");
        }
        value(depth + 1);
        space();
        if (textValue[i] === end) {
          i++;
          return;
        }
        check(textValue[i++] === ",", "INVALID_JSON");
        space();
      }
      rejectSnapshot("INVALID_JSON");
    }
    const start = i;
    while (i < textValue.length && !/[\s,}\]]/.test(textValue[i])) i++;
    check(
      /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(
        textValue.slice(start, i),
      ),
      "INVALID_JSON",
    );
  }
  value(1);
  space();
  check(i === textValue.length, "INVALID_JSON");
  try {
    return JSON.parse(textValue);
  } catch {
    rejectSnapshot("INVALID_JSON");
  }
}

/** Future file paths only. Historical hints and original artifact names never enter this function as destinations. */
export function snapshotRelativePath(v) {
  text(v, 4096);
  const parts = v.split("/");
  check(
    parts.length <= 32 &&
      parts.every(
        (p) =>
          p.length > 0 &&
          p.length <= 240 &&
          p !== "." &&
          p !== ".." &&
          !/[. ]$/.test(p) &&
          !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p) &&
          /^[A-Za-z0-9_. -]+$/.test(p),
      ),
    "PATH_UNSAFE",
  );
  return v;
}
function pathsUnique(paths) {
  const names = paths.map((p) => snapshotRelativePath(p).toLowerCase());
  const all = new Set(names);
  check(all.size === names.length, "PATH_COLLISION");
  for (const name of names) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++)
      check(!all.has(parts.slice(0, i).join("/")), "PATH_COLLISION");
  }
}
export { pathsUnique as snapshotPathsUnique };
function hint(v) {
  text(v, 4096, true);
  check(!/^[a-z][a-z0-9+.-]*:\/\//i.test(v));
}

export function validatePortableSettings(s) {
  keys(s, [
    "schemaVersion",
    "units",
    "sources",
    "assignments",
    "identifierMappings",
    "dueDay",
    "days",
    "sync",
  ]);
  check(s.schemaVersion === 3);
  list(s.units, 1000);
  list(s.sources, 1000);
  list(s.identifierMappings, 10000);
  check(record(s.assignments));
  check(Object.keys(s.assignments).length <= 1000, "RESOURCE_LIMIT");
  for (const row of s.sources) {
    keys(row, ["id", "unitId", "bindingRevision", "name", "kind"], ["scanner"]);
    text(row.name, 512);
    enumeration(row.kind, ["local", "network"]);
  }
  // Ephemeral validator input only: never returned as a restored config or permission.
  shared(() => validateConfig({ ...s, sources: s.sources.map((row) => ({ ...row, path: "" })) }));
  return s;
}
function provenance(p) {
  check(record(p));
  if (p.kind === "legacy-configured") keys(p, ["kind"]);
  else if (p.kind === "operator-entered") {
    keys(p, ["kind", "confirmedAt"]);
    iso(p.confirmedAt);
  } else {
    keys(p, ["kind", "confirmedAt", "contentDigest", "page", "ruleId"]);
    check(p.kind === "printed-confirmed");
    iso(p.confirmedAt);
    hex(p.contentDigest);
    integer(p.page, 1, 10000);
    text(p.ruleId, 80);
  }
}
function binding(v, units, sources) {
  keys(v, [], ["sourceId", "unitId", "bindingRevision", "relativePath"]);
  if (own(v, "unitId")) check(units.has(v.unitId), "GRAPH_INVALID");
  if (own(v, "sourceId")) {
    const source = sources.get(v.sourceId);
    check(
      source &&
        v.unitId &&
        Number.isSafeInteger(v.bindingRevision) &&
        v.bindingRevision > 0 &&
        v.bindingRevision <= source.bindingRevision,
      "GRAPH_INVALID",
    );
    if (v.bindingRevision === source.bindingRevision)
      check(source.unitId === v.unitId, "GRAPH_INVALID");
  } else optional(v, "bindingRevision", (x) => integer(x, 1));
  optional(v, "relativePath", (x) => {
    if (x !== null) hint(x);
  });
}
function identity(v, r, units, sources, mappings) {
  keys(
    v,
    ["state", "printed"],
    [
      "unitId",
      "archiveRoot",
      "sourceId",
      "bindingRevision",
      "intendedUnitId",
      "basis",
      "mappingRefs",
      "modelEvidence",
      "evidenceIncomplete",
    ],
  );
  enumeration(v.state, ["assigned", "unassigned", "conflict"]);
  list(v.printed, 64);
  optional(v, "modelEvidence", (x) => list(x, 32));
  optional(v, "basis", (x) => enumeration(x, ["source", "printed", "operator"]));
  optional(v, "evidenceIncomplete", bool);
  for (const field of ["unitId", "intendedUnitId"])
    optional(v, field, (x) => check(units.has(x), "GRAPH_INVALID"));
  if (own(v, "archiveRoot")) {
    text(v.archiveRoot, 121);
    check(v.unitId && units.get(v.unitId).archiveRoot === v.archiveRoot, "GRAPH_INVALID");
  }
  if (v.state === "assigned") check(v.unitId && v.archiveRoot, "GRAPH_INVALID");
  binding(
    Object.fromEntries(
      ["unitId", "sourceId", "bindingRevision"].filter((k) => own(v, k)).map((k) => [k, v[k]]),
    ),
    units,
    sources,
  );
  for (const e of [...v.printed, ...(v.modelEvidence ?? [])]) {
    keys(e, ["kind", "value", "page"], ["model", "ruleId"]);
    text(e.value, 200);
    integer(e.page, 1, r.pages);
    optional(e, "model", (x) => enumeration(x, models));
    optional(e, "ruleId", (x) => text(x, 80));
    shared(() =>
      validatePrintedIdentity(
        e.kind === "model" ? { modelEvidence: [e] } : { printed: [e] },
        undefined,
        r.pages,
      ),
    );
  }
  optional(v, "mappingRefs", (refs) => {
    list(refs, 10000);
    unique(refs, (ref) => ref.id);
    for (const ref of refs) {
      keys(ref, ["id", "revision"], ["provenance"]);
      const m = mappings.get(ref.id);
      check(m && m.revision === ref.revision && m.unitId === v.unitId, "GRAPH_INVALID");
      if (own(ref, "provenance")) {
        provenance(ref.provenance);
        check(canonical(ref.provenance) === canonical(m.provenance), "GRAPH_INVALID");
      }
    }
  });
}
function report(r, units, sources, mappings) {
  keys(
    r,
    [
      "id",
      "scanner",
      "date",
      "time",
      "fileName",
      "sizeKb",
      "type",
      "suggested",
      "confidence",
      "needsReview",
      "measurements",
      "pages",
    ],
    [
      "identity",
      "contentDigest",
      "importRelativePath",
      "contentVariantOf",
      "program",
      "parserRevision",
      "autoFiled",
      "printedStatus",
      "printedSections",
      "software",
      "extractionNotes",
      "extractionIncomplete",
      "source",
    ],
  );
  text(r.id, 4096);
  text(r.fileName, 512);
  enumeration(r.scanner, models);
  timestamp(r.date, r.time);
  finite(r.sizeKb);
  check(r.sizeKb >= 0);
  enumeration(r.type, types);
  enumeration(r.suggested, types);
  enumeration(r.confidence, ["certain", "likely", "uncertain"]);
  bool(r.needsReview);
  integer(r.pages, 1, 10000);
  optional(r, "program", (x) =>
    enumeration(x, ["daily", "monthly", "constancy", "other", "unknown"]),
  );
  optional(r, "parserRevision", (x) => integer(x, 0, 2));
  optional(r, "autoFiled", bool);
  optional(r, "extractionIncomplete", bool);
  optional(r, "printedStatus", (x) => enumeration(x, statuses));
  optional(r, "source", (x) => check(x === "uploaded"));
  optional(r, "contentDigest", hex);
  optional(r, "importRelativePath", hint);
  optional(r, "software", (x) => text(x, 512));
  optional(r, "extractionNotes", (x) => {
    list(x, 1000);
    x.forEach((n) => text(n, 4096, true));
  });
  optional(r, "contentVariantOf", (x) => {
    list(x, 1000);
    unique(x);
    x.forEach((id) => text(id, 4096));
  });
  optional(r, "printedSections", (x) => {
    list(x, 10000);
    for (const s of x) {
      keys(s, ["label", "status", "page"]);
      text(s.label, 512);
      enumeration(s.status, statuses);
      integer(s.page, 1, r.pages);
    }
  });
  list(r.measurements, 10000);
  for (const m of r.measurements) {
    keys(
      m,
      ["metric", "context", "value", "unit", "lower", "upper", "baseline", "page"],
      ["tube", "slice", "mode", "kv", "kernel", "referenceDate", "referenceTest", "limitSource"],
    );
    enumeration(m.metric, [
      "water",
      "noise",
      "homogeneity",
      "slice",
      "mtf50",
      "mtf10",
      "ctdi",
      "lightmarker",
      "externalmarker",
      "sagcor",
      "topogram",
      "table",
      "lowcontrast",
      "contrast",
      "air",
    ]);
    text(m.context, 4096, true);
    text(m.unit, 128);
    finite(m.value);
    finite(m.lower);
    finite(m.upper);
    check(m.lower <= m.upper);
    if (m.baseline !== null) finite(m.baseline);
    integer(m.page, 1, r.pages);
    optional(m, "tube", (x) => enumeration(x, ["A", "B"]));
    optional(m, "slice", finite);
    optional(m, "mode", (x) => text(x, 512, true));
    optional(m, "kv", finite);
    optional(m, "kernel", (x) => text(x, 512, true));
    optional(m, "referenceDate", (x) => timestamp(x, "00:00"));
    optional(m, "referenceTest", bool);
    optional(m, "limitSource", (x) => check(x === "printed"));
  }
  optional(r, "identity", (v) => identity(v, r, units, sources, mappings));
}
export function canonical(v) {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (record(v))
    return (
      "{" +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(v[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(v);
}

export function parseSnapshotManifest(textValue) {
  const m = boundedSnapshotJson(textValue);
  keys(m, [
    "kind",
    "version",
    "createdAt",
    "app",
    "completeness",
    "settings",
    "locationHints",
    "catalog",
    "filings",
    "inbox",
    "history",
    "members",
  ]);
  check(m.kind === "ctqa-portable-snapshot" && m.version === 1, "FORMAT_UNSUPPORTED");
  iso(m.createdAt);
  keys(m.app, ["id", "settingsSchema", "catalogVersion", "parserRevision"]);
  check(
    m.app.id === "ctqa-manager" &&
      m.app.settingsSchema === 3 &&
      m.app.catalogVersion === 1 &&
      m.app.parserRevision === 2,
    "FORMAT_UNSUPPORTED",
  );
  enumeration(m.completeness, ["complete", "incomplete"]);
  list(m.catalog, SNAPSHOT_LIMITS.reports);
  list(m.inbox, SNAPSHOT_LIMITS.inbox);
  list(m.members, SNAPSHOT_LIMITS.members);
  list(m.filings, SNAPSHOT_LIMITS.reports);
  list(m.locationHints, 1000);
  validatePortableSettings(m.settings);
  const units = new Map(m.settings.units.map((u) => [u.id, u])),
    sources = new Map(m.settings.sources.map((s) => [s.id, s])),
    mappings = new Map(m.settings.identifierMappings.map((x) => [x.id, x]));
  unique(m.locationHints, (h) => h.sourceId);
  check(m.locationHints.length === sources.size, "GRAPH_INVALID");
  for (const h of m.locationHints) {
    keys(h, ["sourceId", "path", "disposition"]);
    check(sources.has(h.sourceId) && h.disposition === "inactive", "GRAPH_INVALID");
    hint(h.path);
  }
  const members = new Map(),
    used = new Set();
  let total = 0,
    metadata = utf8Length(textValue);
  pathsUnique(m.members.map((x) => x.name));
  for (const member of m.members) {
    keys(member, ["name", "kind", "byteLength", "sha256"]);
    snapshotRelativePath(member.name);
    enumeration(member.kind, [
      "report-pdf",
      "inbox-pdf",
      "inbox-metadata",
      "inbox-ack",
      "inbox-opaque",
    ]);
    integer(member.byteLength, 0, SNAPSHOT_LIMITS.payload);
    hex(member.sha256);
    if (member.kind === "inbox-metadata") {
      check(member.byteLength <= SNAPSHOT_LIMITS.inboxMetadata, "METADATA_LIMIT");
      metadata += member.byteLength;
    }
    if (member.kind === "inbox-ack") {
      check(member.byteLength <= SNAPSHOT_LIMITS.inboxAck, "METADATA_LIMIT");
      metadata += member.byteLength;
    }
    total += member.byteLength;
    members.set(member.name, member);
  }
  check(total <= SNAPSHOT_LIMITS.totalPayload, "RESOURCE_LIMIT");
  check(metadata <= SNAPSHOT_LIMITS.metadata, "METADATA_LIMIT");
  const memberFor = (name, kind) => {
    const v = members.get(name);
    check(v && v.kind === kind, "GRAPH_INVALID");
    used.add(name);
    return v;
  };
  const reports = new Map(),
    destinations = [],
    blockers = [];
  for (const c of m.catalog) {
    keys(c, ["key", "record", "pathDisposition", "destination", "payload"]);
    hex(c.key);
    check(c.pathDisposition === "inactive-history");
    keys(
      c.record,
      ["version", "report", "path", "digest"],
      ["sources", "occurrences", "scopedSources"],
    );
    check(c.record.version === 1);
    hint(c.record.path);
    hex(c.record.digest);
    report(c.record.report, units, sources, mappings);
    const r = c.record.report;
    check(c.key === sha256(r.id) && !reports.has(r.id), "DUPLICATE_ID");
    reports.set(r.id, c);
    const p = memberFor(c.payload, "report-pdf");
    check(
      p.byteLength > 0 &&
        p.sha256 === c.record.digest &&
        (!r.contentDigest || r.contentDigest === c.record.digest),
      "GRAPH_INVALID",
    );
    if (c.destination !== null) {
      snapshotRelativePath(c.destination);
      check(
        r.identity?.unitId &&
          c.destination.split("/")[0] === units.get(r.identity.unitId)?.archiveRoot &&
          /\.pdf$/i.test(c.destination),
        "GRAPH_INVALID",
      );
      destinations.push(c.destination);
    } else blockers.push({ code: "destination-unresolved", reportId: r.id });
    optional(c.record, "sources", (v) => {
      check(record(v));
      for (const [key, source] of Object.entries(v)) {
        check(
          /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(source) &&
            (key === source || key === source.slice(0, 64)),
        );
      }
    });
    optional(c.record, "scopedSources", (v) => {
      list(v, 10000);
      unique(v);
      v.forEach(hex);
    });
    optional(c.record, "occurrences", (v) => {
      list(v, 10000);
      unique(v, canonical);
      for (const o of v) {
        keys(o, ["source", "sourceId", "unitId", "bindingRevision", "relativePath"]);
        check(typeof o.source === "string" && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(o.source));
        binding(
          Object.fromEntries(Object.entries(o).filter(([k]) => k !== "source")),
          units,
          sources,
        );
      }
    });
    const knownScopes = new Set(
      (c.record.occurrences ?? []).map((o) =>
        sha256(JSON.stringify([o.sourceId, o.unitId, o.bindingRevision, o.source])),
      ),
    );
    if ((c.record.scopedSources ?? []).some((key) => !knownScopes.has(key)))
      blockers.push({ code: "catalog-binding-unverified", reportId: r.id });
    let identityOkay =
      r.identity?.state === "assigned" &&
      !units.get(r.identity.unitId)?.provisional &&
      units.get(r.identity.unitId)?.model === r.scanner;
    try {
      validatePrintedIdentity(r.identity, r.scanner, r.pages);
      if (r.identity?.state === "assigned")
        validateAssignmentEvidence(
          r,
          units.get(r.identity.unitId),
          m.settings.units,
          m.settings.identifierMappings,
        );
    } catch {
      identityOkay = false;
    }
    if (!identityOkay) blockers.push({ code: "identity-unresolved", reportId: r.id });
  }
  pathsUnique(destinations);
  for (const c of m.catalog)
    for (const id of c.record.report.contentVariantOf ?? [])
      check(reports.has(id) && id !== c.record.report.id, "GRAPH_INVALID");
  for (const [id, decision] of Object.entries(m.settings.assignments)) {
    const c = reports.get(id);
    check(c, "GRAPH_INVALID");
    try {
      validateAssignmentEvidence(
        c.record.report,
        units.get(decision.unitId),
        m.settings.units,
        m.settings.identifierMappings,
      );
    } catch {
      blockers.push({ code: "assignment-conflict", reportId: id });
    }
  }
  unique(m.filings, (f) => f.reportId);
  for (const f of m.filings) {
    keys(f, ["reportId", "type", "sha256", "byteLength"]);
    const c = reports.get(f.reportId);
    check(c, "GRAPH_INVALID");
    enumeration(f.type, types);
    hex(f.sha256);
    integer(f.byteLength, 1, SNAPSHOT_LIMITS.payload);
    check(
      c.record.digest === f.sha256 && members.get(c.payload).byteLength === f.byteLength,
      "GRAPH_INVALID",
    );
  }
  unique(m.inbox, (x) => x.id);
  for (const entry of m.inbox) {
    keys(entry, ["id", "state", "artifacts", "acknowledgement"]);
    check(typeof entry.id === "string" && /^(?:recovery-)?[a-f0-9]{64}$/.test(entry.id));
    enumeration(entry.state, ["valid", "partial", "damaged", "unverifiable", "orphan"]);
    enumeration(entry.acknowledgement, ["none", "legacy-reviewed", "sidecar", "unverifiable"]);
    list(entry.artifacts, 4096);
    unique(entry.artifacts, (a) => a.originalName);
    for (const a of entry.artifacts) {
      keys(a, ["role", "originalName", "status"], ["member"]);
      enumeration(a.role, ["metadata", "pdf", "ack", "orphan"]);
      text(a.originalName, 4096);
      enumeration(a.status, ["present", "missing", "unverifiable"]);
      if (a.status === "present")
        memberFor(
          a.member,
          {
            metadata: "inbox-metadata",
            pdf: "inbox-pdf",
            ack: "inbox-ack",
            orphan: "inbox-opaque",
          }[a.role],
        );
      else check(!own(a, "member"));
    }
    if (
      entry.state !== "valid" ||
      entry.artifacts.some((a) => a.status !== "present") ||
      entry.acknowledgement === "unverifiable"
    )
      blockers.push({ code: "inbox-recovery-required", inboxId: entry.id });
  }
  check(used.size === members.size, "GRAPH_INVALID");
  keys(m.history, ["coverage", "entries"]);
  enumeration(m.history.coverage, ["current-session-only", "unavailable"]);
  list(m.history.entries, 10000);
  if (m.history.coverage === "unavailable") check(m.history.entries.length === 0);
  for (const h of m.history.entries) {
    keys(h, ["id", "type", "at"], ["previous", "batchId", "note"]);
    check(reports.has(h.id), "GRAPH_INVALID");
    enumeration(h.type, types);
    optional(h, "previous", (x) => enumeration(x, types));
    integer(h.at);
    optional(h, "note", (x) => { text(x, 300); check(x.trim().length > 0); });
    optional(h, "batchId", (x) => integer(x, 1));
  }
  const active = new Map(),
    unitKinds = new Map();
  for (const mapping of m.settings.identifierMappings.filter((x) => x.status === "active")) {
    const k = canonical([mapping.model, mapping.kind, mapping.value]);
    const prior = active.get(k),
      unitKey = canonical([mapping.unitId, mapping.kind]),
      priorValue = unitKinds.get(unitKey);
    if ((prior && prior !== mapping.unitId) || (priorValue && priorValue !== mapping.value))
      blockers.push({ code: "mapping-ambiguity" });
    active.set(k, mapping.unitId);
    unitKinds.set(unitKey, mapping.value);
  }
  return { manifest: m, blockers };
}
