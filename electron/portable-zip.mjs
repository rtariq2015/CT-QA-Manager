import { zipSync } from "fflate";
import {
  canonical,
  parseSnapshotManifest,
  snapshotPathsUnique,
  SNAPSHOT_LIMITS,
} from "./portable-snapshot-schema.mjs";
import {
  validatePortableSnapshot,
  portableSnapshotStatus,
  readSnapshotPayload,
  disposePortableSnapshot,
  SnapshotError,
} from "./portable-snapshot-validation.mjs";
const ENVELOPES = ["manifest.json", "manifest.sha256"];
export const PORTABLE_ZIP_LIMITS = Object.freeze({
  entries: SNAPSHOT_LIMITS.members + 2,
  archive: SNAPSHOT_LIMITS.totalPayload + SNAPSHOT_LIMITS.metadata + 65 + 4098 * (76 + 8192) + 22,
  working: 768 * 1024 * 1024,
});
export class PortableZipError extends Error {
  code;
  constructor(code) {
    super(code);
    this.code = code;
    this.name = "PortableZipError";
  }
}
function requireZip(value, code = "ZIP_STRUCTURE") {
  if (!value) throw new PortableZipError(code);
}
const abort = (signal) => requireZip(!signal?.aborted, "ZIP_ABORTED");
function complete(value) {
  const status = portableSnapshotStatus(value);
  requireZip(status.completeness === "complete" && !status.blockers.length, "ZIP_INELIGIBLE");
}
function workingLimit(options) {
  const descriptor = Object.getOwnPropertyDescriptor(options, "workingLimit");
  if (!descriptor) {
    requireZip(!("workingLimit" in options), "ZIP_WORKING_LIMIT");
    return PORTABLE_ZIP_LIMITS.working;
  }
  requireZip(
    "value" in descriptor &&
      typeof descriptor.value === "number" &&
      Number.isSafeInteger(descriptor.value) &&
      descriptor.value > 0 &&
      descriptor.value <= PORTABLE_ZIP_LIMITS.working,
    "ZIP_WORKING_LIMIT",
  );
  return descriptor.value;
}
function reservation(size, limit) {
  requireZip(Number.isSafeInteger(size) && size <= limit, "ZIP_WORKING_LIMIT");
}
function copyInput(input, limit) {
  const proto = Object.getPrototypeOf(Uint8Array.prototype);
  requireZip(ArrayBuffer.isView(input), "ZIP_INPUT");
  requireZip(
    Reflect.apply(Object.getOwnPropertyDescriptor(proto, Symbol.toStringTag).get, input, []) ===
      "Uint8Array",
    "ZIP_INPUT",
  );
  const buffer = Reflect.apply(Object.getOwnPropertyDescriptor(proto, "buffer").get, input, []);
  // ArrayBuffer intrinsic rejects SharedArrayBuffer without reading caller properties.
  Reflect.apply(
    Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength").get,
    buffer,
    [],
  );
  const resizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resizable")?.get;
  requireZip(!resizable || !Reflect.apply(resizable, buffer, []), "ZIP_INPUT");
  const length = Reflect.apply(Object.getOwnPropertyDescriptor(proto, "byteLength").get, input, []);
  requireZip(length >= 22 && length <= PORTABLE_ZIP_LIMITS.archive, "ZIP_OUTER_LIMIT");
  // Four archive-equivalent copies plus scoped Inbox and digest scratch <=2A+3C.
  reservation(
    6 * length + 8 * SNAPSHOT_LIMITS.metadata + 1024 * PORTABLE_ZIP_LIMITS.entries + 3 * 1024,
    limit,
  );
  const copy = new Uint8Array(length);
  Uint8Array.prototype.set.call(copy, input);
  return copy;
}
const table = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c >>> 0;
}
function crc32(bytes, signal) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    if (!(i % 65536)) abort(signal);
    crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
async function hash(bytes, signal) {
  abort(signal);
  const result = await crypto.subtle.digest("SHA-256", bytes);
  abort(signal);
  return Array.from(new Uint8Array(result))
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}
/** Independent bounded header parser. No fflate reader, extraction, allocation from declared sizes. */
function inspect(bytes, signal) {
  const view = new DataView(bytes.buffer);
  const bounds = (offset, size) =>
    requireZip(
      Number.isSafeInteger(offset) &&
        Number.isSafeInteger(size) &&
        offset >= 0 &&
        size >= 0 &&
        offset + size <= bytes.length,
    );
  const u16 = (offset) => {
    bounds(offset, 2);
    return view.getUint16(offset, true);
  };
  const u32 = (offset) => {
    bounds(offset, 4);
    return view.getUint32(offset, true);
  };
  const eocd = bytes.length - 22;
  requireZip(
    u32(eocd) === 0x06054b50 && u16(eocd + 4) === 0 && u16(eocd + 6) === 0 && u16(eocd + 20) === 0,
  );
  const count = u16(eocd + 10),
    size = u32(eocd + 12),
    central = u32(eocd + 16);
  requireZip(
    count >= 2 && count <= PORTABLE_ZIP_LIMITS.entries && u16(eocd + 8) === count,
    "ZIP_ENTRY_LIMIT",
  );
  requireZip(central < eocd && central + size === eocd);
  const entries = [];
  let cursor = central,
    total = 0;
  for (let i = 0; i < count; i++) {
    abort(signal);
    bounds(cursor, 46);
    requireZip(cursor + 46 <= eocd && u32(cursor) === 0x02014b50);
    requireZip(
      u16(cursor + 4) === 20 &&
        u16(cursor + 6) === 20 &&
        u16(cursor + 8) === 0 &&
        u16(cursor + 10) === 0 &&
        u16(cursor + 12) === 0 &&
        u16(cursor + 14) === 33,
    );
    requireZip(
      u16(cursor + 30) === 0 &&
        u16(cursor + 32) === 0 &&
        u16(cursor + 34) === 0 &&
        u16(cursor + 36) === 0 &&
        u32(cursor + 38) === 0,
    );
    const nameLength = u16(cursor + 28),
      compressed = u32(cursor + 20),
      length = u32(cursor + 24),
      local = u32(cursor + 42);
    requireZip(
      nameLength > 0 &&
        nameLength <= 4096 &&
        compressed === length &&
        length <= SNAPSHOT_LIMITS.payload,
      "ZIP_ENTRY_LIMIT",
    );
    bounds(cursor + 46, nameLength);
    requireZip(cursor + 46 + nameLength <= eocd);
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    requireZip(
      rawName.every((c) => c > 0 && c < 128),
      "ZIP_NAME",
    );
    const name = new TextDecoder().decode(rawName);
    bounds(local, 30);
    requireZip(local < central && u32(local) === 0x04034b50);
    requireZip(
      u16(local + 4) === 20 &&
        u16(local + 6) === 0 &&
        u16(local + 8) === 0 &&
        u16(local + 10) === 0 &&
        u16(local + 12) === 33,
    );
    requireZip(
      u32(local + 14) === u32(cursor + 16) &&
        u32(local + 18) === length &&
        u32(local + 22) === length &&
        u16(local + 26) === nameLength &&
        u16(local + 28) === 0,
    );
    const data = local + 30 + nameLength,
      end = data + length;
    requireZip(end <= central);
    bounds(local + 30, nameLength);
    requireZip(rawName.every((c, j) => c === bytes[local + 30 + j]));
    total += length;
    requireZip(
      total <= SNAPSHOT_LIMITS.totalPayload + SNAPSHOT_LIMITS.metadata + 65,
      "ZIP_ENTRY_LIMIT",
    );
    entries.push({ name, offset: local, end, data, size: length, crc: u32(cursor + 16) });
    cursor += 46 + nameLength;
  }
  requireZip(cursor === eocd);
  snapshotPathsUnique(entries.map((e) => e.name));
  let end = 0;
  for (const entry of [...entries].sort((a, b) => a.offset - b.offset)) {
    requireZip(entry.offset === end); // also rejects reused offsets, overlaps, gaps, hidden locals
    end = entry.end;
  }
  requireZip(end === central);
  const manifest = entries.find((e) => e.name === ENVELOPES[0]),
    checksum = entries.find((e) => e.name === ENVELOPES[1]);
  requireZip(
    manifest && checksum && manifest.size <= SNAPSHOT_LIMITS.metadata && checksum.size === 65,
    "ZIP_ENVELOPE",
  );
  const payloadSize = entries
    .filter((e) => !ENVELOPES.includes(e.name))
    .reduce((n, e) => n + e.size, 0);
  requireZip(payloadSize <= SNAPSHOT_LIMITS.totalPayload, "ZIP_ENTRY_LIMIT");
  for (const entry of entries) {
    abort(signal);
    requireZip(crc32(bytes.subarray(entry.data, entry.end), signal) === entry.crc, "ZIP_CRC");
  }
  return entries;
}
function sanitized(error) {
  if (error instanceof PortableZipError || error instanceof SnapshotError) throw error;
  throw new PortableZipError(error instanceof RangeError ? "ZIP_ALLOCATION" : "ZIP_REJECTED");
}
/** Pure bounded reader; no filesystem, network, extraction destination, permission or restore. */
export async function readPortableZip(input, options = {}) {
  let bytes, result;
  const payloads = [];
  try {
    const limit = workingLimit(options);
    abort(options.signal);
    bytes = copyInput(input, limit); // private owned snapshot before first await
    const entries = inspect(bytes, options.signal);
    const manifest = entries.find((e) => e.name === ENVELOPES[0]),
      checksum = entries.find((e) => e.name === ENVELOPES[1]);
    requireZip(
      manifest && checksum && manifest.size <= SNAPSHOT_LIMITS.metadata && checksum.size === 65,
      "ZIP_ENVELOPE",
    );
    const manifestBytes = bytes.subarray(manifest.data, manifest.end);
    const expected = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(checksum.data, checksum.end),
    );
    requireZip(
      /^[a-f0-9]{64}\n$/.test(expected) &&
        expected === (await hash(manifestBytes, options.signal)) + "\n",
      "ZIP_MANIFEST_HASH",
    );
    const text = new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes);
    const parsed = parseSnapshotManifest(text);
    requireZip(
      parsed.manifest.completeness === "complete" && !parsed.blockers.length,
      "ZIP_INELIGIBLE",
    );
    requireZip(parsed.manifest.members.length === entries.length - 2, "ZIP_INVENTORY");
    for (const member of parsed.manifest.members) {
      const entry = entries.find((e) => e.name === member.name && !ENVELOPES.includes(e.name));
      requireZip(entry && entry.size === member.byteLength, "ZIP_INVENTORY");
    }
    for (const e of entries) {
      abort(options.signal);
      if (!ENVELOPES.includes(e.name))
        payloads.push({ name: e.name, bytes: bytes.slice(e.data, e.end) });
    }
    result = await validatePortableSnapshot(text, payloads);
    abort(options.signal);
    complete(result);
    const published = result;
    result = undefined;
    return published;
  } catch (error) {
    return sanitized(error);
  } finally {
    if (result) disposePortableSnapshot(result);
    bytes?.fill(0);
    for (const p of payloads) p.bytes.fill(0);
    payloads.length = 0;
  }
}
/** New archive bytes and independently verified ownership only; never save/download/transfer. */
export async function writePortableZip(source, options = {}) {
  const temporary = [];
  let files;
  let output, result;
  try {
    const limit = workingLimit(options);
    abort(options.signal);
    complete(source);
    const manifest = source.manifest;
    snapshotPathsUnique([...ENVELOPES, ...manifest.members.map((m) => m.name)]);
    const text = canonical(manifest);
    const metadataSize = new TextEncoder().encode(text).length;
    requireZip(metadataSize <= SNAPSHOT_LIMITS.metadata, "ZIP_METADATA_LIMIT");
    const payloadSize = manifest.members.reduce((n, m) => n + m.byteLength, 0);
    const archiveSize =
      payloadSize +
      metadataSize +
      65 +
      22 +
      [...ENVELOPES, ...manifest.members.map((m) => m.name)].reduce(
        (n, name) => n + 76 + 2 * name.length,
        0,
      );
    requireZip(archiveSize <= PORTABLE_ZIP_LIMITS.archive, "ZIP_OUTER_LIMIT");
    const largestPayload = manifest.members.reduce((n, m) => Math.max(n, m.byteLength), 0);
    const largestInboxPdf = manifest.members
      .filter((m) => m.kind === "inbox-pdf")
      .reduce((n, m) => Math.max(n, m.byteLength), 0);
    // Current schema3 IDs: source-(64hex or36UUID)<=71, unit-...<=69,
    // positive safe revision<=16 digits, nulls/JSON punctuation: prefix<170 UTF8 bytes.
    // C1024 conservatively bounds the separately live prefix, plus its scoped copy.
    const prefix = manifest.inbox.length ? 1024 : 0;
    const scoped = manifest.inbox.length ? largestInboxPdf + prefix : 0;
    const digestScratch = Math.max(largestPayload, metadataSize, scoped);
    reservation(
      4 * payloadSize +
        2 * archiveSize +
        8 * metadataSize +
        prefix +
        scoped +
        digestScratch +
        1024 * (manifest.members.length + 2),
      limit,
    );
    // Full inventory has been validated before a key map can erase duplicates/aliases.
    files = Object.create(null);
    const manifestBytes = new TextEncoder().encode(text);
    temporary.push(manifestBytes);
    files["manifest.json"] = manifestBytes;
    const checksum = new TextEncoder().encode((await hash(manifestBytes, options.signal)) + "\n");
    temporary.push(checksum);
    files["manifest.sha256"] = checksum;
    complete(source);
    abort(options.signal);
    for (const member of manifest.members) {
      abort(options.signal);
      complete(source);
      const copy = readSnapshotPayload(source, member.name);
      temporary.push(copy);
      files[member.name] = copy;
    }
    output = zipSync(files, { level: 0, os: 0, attrs: 0, mtime: new Date(1980, 0, 1, 0, 0, 0) });
    result = await readPortableZip(output, {
      workingLimit: limit,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    abort(options.signal);
    complete(source);
    const published = { bytes: output, snapshot: result };
    result = undefined;
    output = undefined;
    return published;
  } catch (error) {
    return sanitized(error);
  } finally {
    if (result) disposePortableSnapshot(result);
    output?.fill(0);
    for (const bytes of temporary) bytes.fill(0);
    temporary.length = 0;
    if (files) for (const name of Object.keys(files)) delete files[name];
  }
}
