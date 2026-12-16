import {
  parseSnapshotManifest,
  boundedSnapshotJson,
  validatePortableSettings,
  snapshotPathsUnique,
  canonical,
  rejectSnapshot,
  SNAPSHOT_LIMITS,
} from "./portable-snapshot-schema.mjs";
import { sha256 } from "./unit-schema.mjs";
export { SnapshotError, SNAPSHOT_LIMITS } from "./portable-snapshot-schema.mjs";
const owned = new WeakMap();
function check(value, code = "SCHEMA_INVALID") {
  if (!value) rejectSnapshot(code);
}
function freeze(v) {
  if (v !== null && typeof v === "object") {
    for (const child of Object.values(v)) freeze(child);
    Object.freeze(v);
  }
  return v;
}
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const exact = (v, required, optional = []) =>
  object(v) &&
  required.every((k) => Object.hasOwn(v, k)) &&
  Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const utf8 = (value) => new TextEncoder().encode(value);
const control = (value) => {
  for (let i = 0; i < value.length; i++)
    if (value.charCodeAt(i) < 32 || value.charCodeAt(i) === 127) return true;
  return false;
};
async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function metadata(bytes, limit) {
  check(bytes.byteLength <= limit, "METADATA_LIMIT");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return rejectSnapshot("INVALID_JSON");
  }
  return boundedSnapshotJson(text, limit);
}
function validBinding(v, m) {
  if (v === undefined) return true;
  if (!exact(v, [], ["sourceId", "unitId", "bindingRevision", "relativePath"])) return false;
  if (v["unitId"] !== undefined && !m.settings.units.some((u) => u.id === v["unitId"]))
    return false;
  if (
    Object.hasOwn(v, "bindingRevision") &&
    (!Number.isSafeInteger(v["bindingRevision"]) || v["bindingRevision"] < 1)
  )
    return false;
  if (v["sourceId"] !== undefined) {
    const s = m.settings.sources.find((s) => s.id === v["sourceId"]);
    if (
      !s ||
      !v["unitId"] ||
      !Number.isSafeInteger(v["bindingRevision"]) ||
      v["bindingRevision"] < 1 ||
      v["bindingRevision"] > s.bindingRevision
    )
      return false;
    if (v["bindingRevision"] === s.bindingRevision && v["unitId"] !== s.unitId) return false;
  }
  return (
    v["relativePath"] === undefined ||
    (typeof v["relativePath"] === "string" &&
      v["relativePath"].length <= 4096 &&
      !control(v["relativePath"]) &&
      !/^(?:[\\/]|[a-z]:)/i.test(v["relativePath"]) &&
      !v["relativePath"].split(/[\\/]/).includes(".."))
  );
}
async function inboxEvidence(entry, state) {
  const artifacts = entry.artifacts,
    get = (role) => artifacts.find((a) => a.role === role),
    bytes = (role) => {
      const name = get(role)?.member;
      return name ? state.payloads.get(name) : undefined;
    };
  if (entry.state !== "valid") return; // Raw damaged artifacts retained; no clinical/acknowledgement promotion.
  check(
    artifacts.every((a) => a.status === "present" && a.role !== "orphan") &&
      artifacts.filter((a) => a.role === "metadata").length === 1 &&
      artifacts.filter((a) => a.role === "pdf").length === 1 &&
      artifacts.filter((a) => a.role === "ack").length <= 1,
    "INBOX_INCONSISTENT",
  );
  const meta = bytes("metadata"),
    pdf = bytes("pdf");
  check(meta && pdf?.byteLength, "INBOX_INCONSISTENT");
  const value = metadata(meta, SNAPSHOT_LIMITS.inboxMetadata);
  check(
    exact(value, ["id", "fileName", "code", "at", "archived"], ["reviewed", "binding"]),
    "INBOX_INCONSISTENT",
  );
  check(
    value["id"] === entry.id &&
      value["archived"] === true &&
      typeof value["fileName"] === "string" &&
      value["fileName"].length > 0 &&
      value["fileName"].length <= 512 &&
      !/[\\/]/.test(value["fileName"]) &&
      !control(value["fileName"]),
    "INBOX_INCONSISTENT",
  );
  check(
    [
      "scanner-unrecognized",
      "invalid-report-date",
      "pdf-password-required",
      "invalid-pdf",
      "pdf-read-failed",
    ].includes(value["code"]) &&
      (value["reviewed"] === undefined || typeof value["reviewed"] === "boolean") &&
      validBinding(value["binding"], state.manifest),
    "INBOX_INCONSISTENT",
  );
  const at = value["at"];
  check(
    typeof at === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(at) &&
      Number.isFinite(Date.parse(at)) &&
      new Date(at).toISOString().replace(".000Z", "Z") === at.replace(".000Z", "Z"),
    "INBOX_INCONSISTENT",
  );
  check(
    get("metadata")?.originalName === entry.id + ".json" &&
      get("pdf")?.originalName === entry.id + ".pdf",
    "INBOX_INCONSISTENT",
  );
  const b = value["binding"] ?? {},
    prefix = utf8(
      JSON.stringify([b["sourceId"] ?? null, b["unitId"] ?? null, b["bindingRevision"] ?? null]),
    );
  const scoped = new Uint8Array(prefix.byteLength + pdf.byteLength);
  scoped.set(prefix);
  scoped.set(pdf, prefix.byteLength);
  check(
    entry.id === (await digest(pdf)) || entry.id === (await digest(scoped)),
    "INBOX_INCONSISTENT",
  );
  const ack = bytes("ack");
  if (entry.acknowledgement === "sidecar") {
    check(ack, "INBOX_INCONSISTENT");
    const a = metadata(ack, SNAPSHOT_LIMITS.inboxAck);
    check(exact(a, ["version", "id", "token", "acknowledged"]), "INBOX_INCONSISTENT");
    const token = sha256(JSON.stringify([await digest(meta), await digest(pdf)]));
    check(
      a["version"] === 1 &&
        a["id"] === entry.id &&
        a["token"] === token &&
        a["acknowledged"] === true,
      "INBOX_INCONSISTENT",
    );
    const name = sha256(JSON.stringify([entry.id, token])) + ".json";
    check(
      get("ack")?.originalName === ".recovery-acks/" + name ||
        get("ack")?.originalName === ".recovery-acks\\" + name,
      "INBOX_INCONSISTENT",
    );
  } else {
    check(!ack, "INBOX_INCONSISTENT");
    if (entry.acknowledgement === "legacy-reviewed")
      check(value["reviewed"] === true, "INBOX_INCONSISTENT");
    else if (entry.acknowledgement === "none")
      check(value["reviewed"] !== true, "INBOX_INCONSISTENT");
  }
}
/** Supplied local inventory only. No fetch, file access, ZIP parsing or restore operation. */
export async function validatePortableSnapshot(text, inventory) {
  const parsed = parseSnapshotManifest(text),
    manifest = parsed.manifest;
  check(Array.isArray(inventory), "INVENTORY_INVALID");
  const lengthDescriptor = Object.getOwnPropertyDescriptor(inventory, "length");
  check(lengthDescriptor && "value" in lengthDescriptor, "INVENTORY_INVALID");
  const length = lengthDescriptor.value;
  check(
    typeof length === "number" &&
      Number.isSafeInteger(length) &&
      length >= 0 &&
      length === manifest.members.length &&
      length <= SNAPSHOT_LIMITS.members,
    "INVENTORY_INVALID",
  );
  const descriptors = new Map(manifest.members.map((m) => [m.name, m])),
    inputs = new Map();
  let total = 0;
  // Validate every actual resource before copying/hashing any payload. No await retains caller inventory.
  // Descriptor reflection is not a Proxy sandbox; no supplied iterator or indexed accessor is invoked.
  for (let index = 0; index < length; index++) {
    const entry = Object.getOwnPropertyDescriptor(inventory, String(index));
    check(entry && "value" in entry, "INVENTORY_INVALID");
    const input = entry.value;
    check(exact(input, ["name", "bytes"]), "INVENTORY_INVALID");
    const properties = Object.getOwnPropertyDescriptors(input);
    check(
      properties["name"] &&
        "value" in properties["name"] &&
        properties["bytes"] &&
        "value" in properties["bytes"],
      "INVENTORY_INVALID",
    );
    const name = properties["name"].value,
      bytes = properties["bytes"].value;
    check(typeof name === "string", "INVENTORY_INVALID");
    const member = descriptors.get(name);
    check(member && !inputs.has(name), "INVENTORY_INVALID");
    check(ArrayBuffer.isView(bytes) && bytes instanceof Uint8Array, "INVENTORY_INVALID");
    // Native slot getters/set copy bytes, never caller accessors, iterators or species constructors.
    const proto = Object.getPrototypeOf(Uint8Array.prototype);
    const byteLength = Reflect.apply(
      Object.getOwnPropertyDescriptor(proto, "byteLength").get,
      bytes,
      [],
    );
    const buffer = Reflect.apply(Object.getOwnPropertyDescriptor(proto, "buffer").get, bytes, []);
    check(buffer instanceof ArrayBuffer, "INVENTORY_INVALID");
    const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resizable")?.get;
    check(!resizable || !Reflect.apply(resizable, buffer, []), "INVENTORY_INVALID");
    check(
      byteLength === member.byteLength && byteLength <= SNAPSHOT_LIMITS.payload,
      "PAYLOAD_MISMATCH",
    );
    total += byteLength;
    check(total <= SNAPSHOT_LIMITS.totalPayload, "RESOURCE_LIMIT");
    inputs.set(name, { view: bytes, byteLength });
  }
  check(inputs.size === manifest.members.length, "INVENTORY_INVALID");
  const payloads = new Map();
  for (const [name, input] of inputs) {
    const copy = new Uint8Array(input.byteLength);
    Uint8Array.prototype.set.call(copy, input.view);
    payloads.set(name, copy);
  }
  inputs.clear();
  const state = { manifest, payloads, blockers: [...parsed.blockers] };
  for (const member of manifest.members)
    check((await digest(payloads.get(member.name))) === member.sha256, "PAYLOAD_MISMATCH");
  for (const entry of manifest.inbox) await inboxEvidence(entry, state);
  const result = Object.freeze({
    manifest: freeze(manifest),
    manifestSha256: await digest(utf8(text)),
    verification: "sha256-integrity-only",
  });
  owned.set(result, state);
  return result;
}
function verified(value) {
  const state = owned.get(value);
  check(state, "VALIDATION_REQUIRED");
  return state;
}
/** Authentic private status; metadata/payload validation does not imply eligibility. */
export function portableSnapshotStatus(value) {
  const state = verified(value);
  return { completeness: state.manifest.completeness, blockers: structuredClone(state.blockers) };
}
/** Invalidate private ownership, including all planner/read/status access. */
export function disposePortableSnapshot(value) {
  const state = verified(value);
  for (const bytes of state.payloads.values()) bytes.fill(0);
  state.payloads.clear();
  owned.delete(value);
}
export function readSnapshotPayload(value, name) {
  const bytes = verified(value).payloads.get(name);
  check(bytes, "INVENTORY_INVALID");
  return bytes.slice();
}
/** A declaration-only empty-target plan; neither a filesystem check nor a successful restoration. */
export function planPortableRestore(value, targetText) {
  const state = verified(value),
    m = state.manifest,
    target = boundedSnapshotJson(targetText);
  check(exact(target, ["settings", "reports", "members"]));
  check(
    Array.isArray(target["reports"]) &&
      target["reports"].length <= 1000 &&
      Array.isArray(target["members"]) &&
      target["members"].length <= 4096,
  );
  const reports = target["reports"],
    members = target["members"];
  if (target["settings"] !== null) validatePortableSettings(target["settings"]);
  const settings = target["settings"],
    conflicts = [],
    blockers = [...state.blockers];
  if (m.completeness !== "complete") blockers.push({ code: "snapshot-incomplete" });
  const seen = new Set();
  for (const report of reports) {
    check(
      exact(report, ["reportId", "sha256"]) &&
        typeof report["reportId"] === "string" &&
        typeof report["sha256"] === "string" &&
        /^[a-f0-9]{64}$/.test(report["sha256"]),
    );
    check(!seen.has(report["reportId"]), "DUPLICATE_ID");
    seen.add(report["reportId"]);
    const incoming = m.catalog.find((c) => c.record.report.id === report["reportId"]);
    if (incoming && incoming.record.digest !== report["sha256"])
      conflicts.push({ code: "report-id-byte-conflict", reportId: incoming.record.report.id });
  }
  snapshotPathsUnique(members);
  if (
    reports.length ||
    members.length ||
    settings?.units.length ||
    settings?.sources.length ||
    settings?.identifierMappings.length ||
    Object.keys(settings?.assignments ?? {}).length
  )
    conflicts.push({ code: "destination-populated" });
  if (settings) {
    for (const unit of settings.units) {
      const incoming = m.settings.units.find((u) => u.id === unit.id);
      if (incoming && canonical(incoming) !== canonical(unit))
        conflicts.push({ code: "unit-identity-conflict" });
    }
    for (const mapping of settings.identifierMappings) {
      const incoming = m.settings.identifierMappings.find((row) => row.id === mapping.id);
      if (incoming && canonical(incoming) !== canonical(mapping))
        conflicts.push({ code: "mapping-provenance-conflict" });
    }
  }
  const eligible = !blockers.length && !conflicts.length;
  return freeze({
    kind: "ctqa-restore-plan",
    restored: false,
    mutations: 0,
    eligible,
    requiresEngineVerification: true,
    permissionsGranted: false,
    blockers,
    conflicts,
    requiredRebinding: m.settings.sources.map((s) => ({
      sourceId: s.id,
      unitId: s.unitId,
      bindingRevision: s.bindingRevision,
      requirement: "explicit-fresh-permission",
    })),
    files: eligible
      ? m.catalog.map((c) => ({
          destination: c.destination,
          payload: c.payload,
          reportId: c.record.report.id,
        }))
      : [],
    historyDisposition: "provenance-only",
  });
}
