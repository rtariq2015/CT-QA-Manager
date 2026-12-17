import { unitDisplayName } from "./qa-unit-name";
import { scannerById, type Report, type ScannerId } from "./qa-data";
import {
  sha256,
  archiveRootFor,
  identifierAliases,
  validateUnitTransition,
  validateAssignmentEvidence,
  readHeaderModel,
  validatePrintedIdentity,
} from "../../electron/unit-schema.mjs";
import {
  normalizeConfig,
  type Config,
  type ScannerUnit,
  type UnitConfig,
  type Source,
  type IdentifierMapping,
} from "./qa-settings";

export interface PrintedUnitEvidence {
  kind: "serial" | "systemId";
  value: string;
  page: number;
  /** Absent on legacy archived observations; never inferred when confirming them. */
  model?: ScannerId;
  ruleId?: string;
}
export interface PrintedModelEvidence {
  kind: "model";
  model: ScannerId;
  value: string;
  page: number;
  ruleId: string;
}
export interface ReportIdentity {
  state: "assigned" | "unassigned" | "conflict";
  unitId?: string;
  archiveRoot?: string;
  sourceId?: string;
  bindingRevision?: number;
  intendedUnitId?: string;
  basis?: "source" | "printed" | "operator";
  printed: PrintedUnitEvidence[];
  mappingRefs?: { id: string; revision: number; provenance?: IdentifierMapping["provenance"] }[];
  modelEvidence?: PrintedModelEvidence[];
  evidenceIncomplete?: boolean;
}
export interface ImportBinding {
  relativePath?: string;
  unitId?: string;
  sourceId?: string;
  bindingRevision?: number;
}
// Omitted creation metadata retains the v2 fixture/import construction contract.
// Actual setup always supplies a creation snapshot, so new registered units get readable roots.
export function newUnit(
  name: string,
  model: ScannerId,
  serial = "",
  creation?: { location: string },
): ScannerUnit {
  const uuid = crypto.randomUUID();
  const id = `unit-${uuid}`,
    archiveNaming = creation
      ? {
          version: 1 as const,
          nameAtCreation: name,
          locationAtCreation: creation.location,
        }
      : undefined;
  return {
    id,
    name,
    model,
    archiveRoot: archiveNaming ? archiveRootFor(id, archiveNaming) : `Unit-${uuid}`,
    ...(archiveNaming ? { archiveNaming, location: creation!.location } : {}),
    ...(serial ? { serial } : {}),
  };
}
export function newSource(
  unit: ScannerUnit,
  path: string,
  kind: "local" | "network" = "local",
): Source {
  return {
    id: `source-${crypto.randomUUID()}`,
    unitId: unit.id,
    bindingRevision: 1,
    scanner: unit.model!,
    name: unit.name,
    path,
    kind,
  };
}
export function headerUnitEvidence(
  pages: { page: number; lines: string[] }[],
): PrintedUnitEvidence[] {
  return headerIdentityEvidence(pages, "vb").printed;
}
/**
 * A second table beside the scanner's can share a row. A label keeps only its own value: the rest
 * of its cell, or the next cell. Every serial number and system ID in the row is kept.
 */
function ownCells(line: string, cells: string[] = []) {
  const product = /^Product[ \t\u00a0]+Name\b[ \t\u00a0]*:?(.*)$/.exec(cells[0] ?? "");
  if (product) return product[1] ? cells[0]! : cells.slice(0, 2).join(" ");
  const identifier = /^(?:Serial[ \t\u00a0]+Number|System[ \t\u00a0]+ID)[ \t\u00a0]*:(.*)$/i,
    anyLabel = /[^\s:]\s*:(?:\s|$)/;
  if (line.includes("|") || !identifier.test(cells[0] ?? "")) return line;
  return cells
    .flatMap((cell, i) => {
      const label = identifier.exec(cell),
        next = cells[i + 1] ?? "";
      if (!label) return [];
      return [label[1] || !next || anyLabel.test(next) ? cell : `${cell} ${next}`];
    })
    .join(" | ");
}
/** Supported leading product-header blocks and VA40 scanner bands at a page's top or bottom only. */
export function headerIdentityEvidence(
  pages: { page: number; lines: string[]; cells?: string[][] }[],
  _layout: "vb" | "va40",
): Pick<ReportIdentity, "printed" | "modelEvidence" | "evidenceIncomplete"> {
  const printed: PrintedUnitEvidence[] = [],
    modelEvidence: PrintedModelEvidence[] = [];
  let incomplete = false;
  const body =
    /^(?:(?:\d+\.\s*)?Quality\b|Summary\b|Test(?:\s+Results|:)|Results for\b|Mode\b|Slice\b|Tolerance\b|(?:Noise|Homogeneity|Lightmarker|Table Position).*(?:\(IEC|Test))/i;
  const metadata =
    /^(?:Software Version|Product Version|Report Date|Reference Date|Date|Time|Customer(?: ID| Name)?|Hospital|Address)\b|^\d{4}-\d\d-\d\d\b|^\d\d\/\d\d\/\d{4}\b/i;
  // Identity observations cannot be filtered by the layout chosen to parse measurements.
  const rule = (
    band: "header" | "footer",
    kind: "model" | "serial" | "systemId",
    model: ScannerId,
  ) =>
    `${band === "footer" || model === "xcite" ? "va40" : "vb"}.${band}.${kind === "systemId" ? "system-id" : kind}.v1`;
  const addModel = (model: ScannerId, value: string, page: number, band: "header" | "footer") => {
    const ruleId = rule(band, "model", model);
    if (modelEvidence.some((e) => e.model === model && e.value === value && e.ruleId === ruleId))
      return;
    if (modelEvidence.length === 32) {
      incomplete = true;
      return;
    }
    modelEvidence.push({ kind: "model", model, value, page, ruleId });
  };
  const addIdentifier = (
    part: string,
    model: ScannerId,
    page: number,
    band: "header" | "footer",
  ) => {
    const match = /^(Serial[ \t\u00a0]+Number|System[ \t\u00a0]+ID)\s*:\s*(.*?)\s*$/i.exec(part);
    if (!match) return;
    const value = match[2]!;
    if (
      !value ||
      value.length > 200 ||
      Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    ) {
      incomplete = true;
      return;
    }
    const kind = /^Serial/i.test(match[1]!) ? "serial" : "systemId",
      ruleId = rule(band, kind, model);
    if (
      printed.some(
        (e) =>
          e.kind === kind &&
          e.value === value &&
          e.page === page &&
          e.model === model &&
          e.ruleId === ruleId,
      )
    )
      return;
    if (printed.length === 64) {
      // A long report repeats its scanner line on every page. Only a new value is lost evidence.
      incomplete ||= !printed.some(
        (e) => e.kind === kind && e.value === value && e.model === model,
      );
      return;
    }
    printed.push({ kind, value, page, model, ruleId });
  };
  for (const p of pages) {
    if (!Number.isSafeInteger(p.page) || p.page < 1 || p.page > 10000) {
      incomplete = true;
      continue;
    }
    let current: ScannerId | undefined,
      end = -1,
      closed = false;
    for (let i = 0; i < Math.min(p.lines.length, 44); i++) {
      const raw = p.lines[i]!.trim();
      if (body.test(raw)) {
        closed = true;
        current = undefined;
      }
      if (closed) continue;
      const row = ownCells(raw, p.cells?.[i]);
      const product =
        /^Product[ \t\u00a0]+Name(?:[ \t\u00a0]*:[ \t\u00a0]*|[ \t\u00a0]+|$)(.*)$/.exec(row);
      const standalone = i < 5 && readHeaderModel(raw) === "xcite";
      if (i < 32 && (product || standalone)) {
        const value = standalone ? raw : product![1]!.trim() || p.lines[++i]?.trim() || "";
        current = readHeaderModel(value);
        if (!current) {
          incomplete = true;
          continue;
        }
        addModel(current, value, p.page, "header");
        end = i + 12;
        continue;
      }
      if (!current || i > end) continue;
      if (raw.length > 600) {
        incomplete = true;
        current = undefined;
        continue;
      }
      const parts = row.split("|").map((v) => v.trim());
      if (
        parts.some(
          (part) =>
            part &&
            !/^(?:Serial[ \t\u00a0]+Number|System[ \t\u00a0]+ID)\s*:/i.test(part) &&
            !metadata.test(part),
        )
      ) {
        closed = true;
        current = undefined;
        continue;
      }
      if (
        parts.length === 1 &&
        /^(?:Serial[ \t\u00a0]+Number|System[ \t\u00a0]+ID)\s*:\s*$/i.test(row)
      ) {
        const value = (p.cells?.[i + 1]?.[0] ?? p.lines[i + 1])?.trim() ?? "";
        if (/^[A-Za-z0-9_][A-Za-z0-9._:/+-]{0,199}$/.test(value)) {
          addIdentifier(row + " " + value, current, p.page, "header");
          i++;
        } else incomplete = true;
      } else for (const part of parts) addIdentifier(part, current, p.page, "header");
    }
    // syngo VA40 prints "facility | SOMATOM X.cite | Serial Number: …" at the top of its pages.
    const footerStart = Math.max(p.lines.length - 4, 0);
    for (const [index, line] of p.lines.entries()) {
      if (index >= 4 && index < footerStart) continue;
      const band = index >= footerStart ? "footer" : "header";
      const parts = line.split("|").map((v) => v.trim());
      const modelValue = parts[1] ?? "";
      if (
        parts.length < 3 ||
        parts.length > 6 ||
        readHeaderModel(modelValue) !== "xcite" ||
        !parts[0] ||
        !parts
          .slice(2)
          .every((part) =>
            /^(?:Serial[ \t\u00a0]+Number|System[ \t\u00a0]+ID|Customer[ \t\u00a0]+ID)\s*:/i.test(
              part,
            ),
          )
      )
        continue;
      if (line.length > 600) {
        incomplete = true;
        continue;
      }
      addModel("xcite", modelValue, p.page, band);
      for (const part of parts.slice(2)) addIdentifier(part, "xcite", p.page, band);
    }
  }
  return { printed, modelEvidence, ...(incomplete ? { evidenceIncomplete: true } : {}) };
}
export function resolveIdentity(
  model: ScannerId,
  printed: PrintedUnitEvidence[],
  config: UnitConfig,
  binding: ImportBinding = {},
  observations: Pick<ReportIdentity, "modelEvidence" | "evidenceIncomplete"> = {},
  reportPages?: number,
): ReportIdentity {
  const active = config.identifierMappings.filter(
    (m) => m.status === "active" && m.model === model,
  );
  const known = (unitId: string, kind: string) =>
    new Set(active.filter((m) => m.unitId === unitId && m.kind === kind).map((m) => m.value));
  const duplicate = (unitId: string) =>
    ["serial", "systemId"].some((kind) => {
      const values = known(unitId, kind);
      return (
        values.size > 1 ||
        [...values].some(
          (value) =>
            new Set(active.filter((m) => m.kind === kind && m.value === value).map((m) => m.unitId))
              .size > 1,
        )
      );
    });
  const base = {
    ...(observations.modelEvidence
      ? { modelEvidence: observations.modelEvidence.map((e) => ({ ...e })) }
      : {}),
    ...(observations.evidenceIncomplete ? { evidenceIncomplete: true } : {}),
    printed: printed.map((e) => ({ ...e })),
    ...(binding.sourceId ? { sourceId: binding.sourceId } : {}),
    ...(binding.bindingRevision ? { bindingRevision: binding.bindingRevision } : {}),
  };
  const references = (unitId: string) => {
    const latest = new Map<string, IdentifierMapping>();
    for (const mapping of active.filter(
      (m) => m.unitId === unitId && printed.some((e) => e.kind === m.kind && e.value === m.value),
    )) {
      const key = JSON.stringify([mapping.kind, mapping.value]),
        previous = latest.get(key);
      if (!previous || previous.revision < mapping.revision) latest.set(key, mapping);
    }
    return latest.size
      ? {
          mappingRefs: [...latest.values()].map((m) => ({
            id: m.id,
            revision: m.revision,
            provenance: { ...m.provenance },
          })),
        }
      : {};
  };
  const source = binding.sourceId
    ? config.sources.find((s) => s.id === binding.sourceId)
    : undefined;
  const explicit = source?.unitId ?? binding.unitId;
  const intended = explicit
    ? config.units.find((u) => u.id === explicit && !u.retired && !u.provisional)
    : undefined;
  const conflict = (): ReportIdentity => ({
    ...base,
    state: "conflict",
    ...(explicit ? { intendedUnitId: explicit } : {}),
  });
  try {
    validatePrintedIdentity({ ...observations, printed }, model, reportPages);
  } catch {
    return conflict();
  }
  if (
    binding.sourceId &&
    (!source ||
      source.bindingRevision !== binding.bindingRevision ||
      (binding.unitId && binding.unitId !== source.unitId))
  )
    return conflict();
  const provisional = explicit && config.units.find((u) => u.id === explicit)?.provisional;
  if (explicit && provisional)
    return printed.length ? conflict() : { ...base, state: "unassigned" };

  if (explicit && !provisional && (!intended || intended.model !== model)) return conflict();
  if (intended && duplicate(intended.id)) return conflict();
  const values = new Map<PrintedUnitEvidence["kind"], Set<string>>();
  for (const e of printed) {
    const set = values.get(e.kind) ?? new Set();
    set.add(e.value);
    values.set(e.kind, set);
  }
  if ([...values.values()].some((v) => v.size > 1)) return conflict();
  const matches = new Set<string>();
  for (const e of printed) {
    const candidates = config.units.filter(
      (u) => !u.retired && !u.provisional && u.model === model && known(u.id, e.kind).has(e.value),
    );
    if (
      new Set(active.filter((m) => m.kind === e.kind && m.value === e.value).map((m) => m.unitId))
        .size > 1 ||
      candidates.some((u) => duplicate(u.id))
    )
      return conflict();
    if (candidates[0]) matches.add(candidates[0].id);
    if (intended && known(intended.id, e.kind).size && !known(intended.id, e.kind).has(e.value))
      return conflict();
  }
  if (matches.size > 1 || (intended && matches.size === 1 && !matches.has(intended.id)))
    return conflict();
  if (intended)
    return {
      ...base,
      state: "assigned",
      unitId: intended.id,
      archiveRoot: intended.archiveRoot,
      basis: source ? "source" : "operator",
      ...references(intended.id),
    };
  const matched = [...matches][0];
  const matchedUnit = config.units.find((u) => u.id === matched);
  if (
    matchedUnit &&
    printed.some(
      (e) => known(matchedUnit.id, e.kind).size && !known(matchedUnit.id, e.kind).has(e.value),
    )
  )
    return conflict();
  return matched
    ? {
        ...base,
        state: "assigned",
        unitId: matched,
        archiveRoot: config.units.find((u) => u.id === matched)!.archiveRoot,
        basis: "printed",
        ...references(matched),
      }
    : { ...base, state: "unassigned" };
}
/** Bounded data for later UI. No registry mutation, prompts, filesystem or filing effects. */
export function identitySetupCandidate(
  report: Report,
  config: UnitConfig,
  binding: ImportBinding = {},
) {
  const observations: ReportIdentity = report.identity ?? { state: "unassigned", printed: [] };
  const resolution = resolveIdentity(
    report.scanner,
    observations.printed,
    config,
    binding,
    observations,
    report.pages,
  );
  const unique = new Map<string, PrintedUnitEvidence>();
  for (const evidence of observations.printed.slice(0, 64))
    if (
      evidence.ruleId &&
      evidence.model === report.scanner &&
      evidence.value.length <= 200 &&
      !config.identifierMappings.some(
        (m) =>
          m.status === "active" &&
          m.model === report.scanner &&
          m.kind === evidence.kind &&
          m.value === evidence.value,
      )
    )
      unique.set(
        JSON.stringify([
          evidence.kind,
          evidence.value,
          evidence.page,
          evidence.model,
          evidence.ruleId,
        ]),
        { ...evidence },
      );
  let valid = true;
  try {
    validatePrintedIdentity(observations, report.scanner, report.pages);
  } catch {
    valid = false;
  }
  const recognized = valid && observations.modelEvidence?.some((e) => e.model === report.scanner);
  const serials = new Set(
    observations.printed
      .filter(
        (e) =>
          e.kind === "serial" && e.ruleId && e.model === report.scanner && e.value.length <= 200,
      )
      .map((e) => e.value),
  );
  const evidenceRequiresReread = observations.printed.some((e) => !e.ruleId || !e.model);
  return {
    resolution,
    unknownIdentifiers: valid ? [...unique.values()] : [],
    identifierPrinted: observations.printed.length > 0,
    evidenceRequiresReread,
    ...(recognized
      ? {
          suggestion: {
            model: report.scanner,
            name: `${scannerById(report.scanner).name}${serials.size === 1 ? ` ${[...serials][0]}` : ""}`.slice(
              0,
              200,
            ),
            nameOrigin: "generated" as const,
            location: "",
          },
        }
      : {}),
    requiresConfirmation:
      resolution.state !== "assigned" || unique.size > 0 || evidenceRequiresReread,
  };
}
/**
 * A configured folder already says which scanner its PDFs are from, so a number the program has
 * not seen before is no reason to stop. It is when saved reports show that number on another
 * scanner, or a different number on this one: then the folder may hold another machine's PDFs.
 * An answer given for one report covers that report only, not later PDFs with the same number.
 */
export function folderSettlesScanner(
  report: Report,
  config: UnitConfig,
  reports: readonly Report[],
): boolean {
  const { state, basis, unitId, printed = [] } = report.identity ?? {};
  if (state !== "assigned" || basis !== "source" || printed.some((e) => !e.ruleId || !e.model))
    return false;
  const unknown = printed.filter(
    (e) =>
      !config.identifierMappings.some(
        (m) =>
          m.status === "active" &&
          m.unitId === unitId &&
          m.model === report.scanner &&
          m.kind === e.kind &&
          m.value === e.value,
      ),
  );
  if (!unknown.length) return true;
  const retired = new Set(config.units.filter((u) => u.retired).map((u) => u.id));
  const own = { serial: new Set<string>(), systemId: new Set<string>() },
    settled = { serial: new Set<string>(), systemId: new Set<string>() };
  for (const saved of reports) {
    if (saved.scanner !== report.scanner || !saved.identity?.printed.length) continue;
    const { state, unitId: other, basis } = effectiveIdentity(saved, config);
    if (state !== "assigned" || !other || retired.has(other)) continue;
    for (const e of saved.identity.printed) {
      if (other === unitId) {
        own[e.kind].add(e.value);
        if (basis !== "operator") settled[e.kind].add(e.value);
      } else if (unknown.some((u) => u.kind === e.kind && u.value === e.value)) return false;
    }
  }
  return unknown.every(
    (e) => settled[e.kind].has(e.value) || [...own[e.kind]].every((value) => value === e.value),
  );
}
/** Explicit future association; report-only decisions remain assignment(). Never called by import. */
export function rememberPrintedIdentifier(
  config: Config,
  report: Report,
  unitId: string,
  selected: PrintedUnitEvidence,
  confirmedAt: string,
  savedReports: Report[],
): UnitConfig {
  if (
    typeof confirmedAt !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(confirmedAt) ||
    !Number.isFinite(Date.parse(confirmedAt)) ||
    new Date(confirmedAt).toISOString() !== confirmedAt
  )
    throw new Error("An exact confirmation timestamp is required");
  const next = normalizeConfig(config),
    unit = next.units.find((u) => u.id === unitId && !u.retired && !u.provisional);
  if (!unit || unit.model !== report.scanner)
    throw new Error("Choose a compatible confirmed physical scanner");
  validateAssignmentEvidence(report, unit, next.units, next.identifierMappings);
  if (
    !Number.isSafeInteger(report.pages) ||
    report.pages < 1 ||
    !report.contentDigest ||
    !/^[a-f0-9]{64}$/.test(report.contentDigest) ||
    !selected.ruleId ||
    !selected.model ||
    selected.model !== report.scanner ||
    selected.page > report.pages ||
    !report.identity?.printed.some(
      (e) =>
        e.kind === selected.kind &&
        e.value === selected.value &&
        e.page === selected.page &&
        e.model === selected.model &&
        e.ruleId === selected.ruleId,
    ) ||
    !report.identity.modelEvidence?.some((e) => e.model === selected.model)
  )
    throw new Error(
      "Confirmed mapping requires exact supported printed evidence and a verified PDF digest",
    );
  if (
    Object.entries(next.assignments).some(
      ([id, decision]) =>
        decision.model === report.scanner &&
        id !== report.id &&
        !savedReports.some((saved) => saved.id === id),
    )
  )
    throw new Error("Saved report evidence is required to validate affected identity assignments");
  validatePrintedIdentity(
    { printed: [selected], modelEvidence: report.identity.modelEvidence },
    report.scanner,
    report.pages,
  );
  const id = `mapping-${sha256(JSON.stringify(["printed-confirmed", unitId, report.scanner, selected.kind, selected.value, report.contentDigest, selected.page, selected.ruleId]))}`;
  const existing = next.identifierMappings.find((m) => m.id === id);
  if (existing) {
    if (
      existing.unitId !== unitId ||
      existing.kind !== selected.kind ||
      existing.value !== selected.value ||
      existing.status !== "active" ||
      existing.provenance.kind !== "printed-confirmed" ||
      existing.provenance.contentDigest !== report.contentDigest ||
      existing.provenance.page !== selected.page ||
      existing.provenance.ruleId !== selected.ruleId
    )
      throw new Error(
        "Existing mapping identity conflicts; retained history must not be overwritten",
      );
    return next;
  }
  const mapping: IdentifierMapping = {
    id,
    unitId,
    model: report.scanner,
    kind: selected.kind,
    value: selected.value,
    status: "active",
    revision:
      Math.max(
        0,
        ...next.identifierMappings
          .filter((m) => m.unitId === unitId && m.kind === selected.kind)
          .map((m) => m.revision),
      ) + 1,
    provenance: {
      kind: "printed-confirmed",
      confirmedAt,
      contentDigest: report.contentDigest,
      page: selected.page,
      ruleId: selected.ruleId,
    },
  };
  return reconcileConfig(
    next,
    { ...next, identifierMappings: [...next.identifierMappings, mapping] },
    [...savedReports, report],
  );
}
export function effectiveIdentity(report: Report, config: Config): ReportIdentity {
  try {
    validatePrintedIdentity(report.identity, report.scanner, report.pages);
  } catch {
    return { ...report.identity, state: "conflict", printed: report.identity?.printed ?? [] };
  }
  const decision = config.assignments?.[report.id];
  if (decision) {
    const unit = config.units?.find((u) => u.id === decision.unitId);
    if (unit?.model === report.scanner)
      return {
        ...report.identity,
        printed: report.identity?.printed ?? [],
        state: "assigned",
        unitId: unit.id,
        archiveRoot: unit.archiveRoot,
        basis: "operator",
      };
  }
  if (
    report.identity?.state === "assigned" &&
    !config.units?.some((u) => u.id === report.identity!.unitId && u.model === report.scanner)
  )
    return { ...report.identity, state: "unassigned" };
  return report.identity ?? { state: "unassigned", printed: [] };
}
export function unitLabel(report: Report, config: Config): string {
  const identity = effectiveIdentity(report, config),
    unit = config.units?.find((u) => u.id === identity.unitId);
  return identity.state === "assigned" && unit
    ? unitDisplayName(unit, config.units ?? [])
    : `${identity.state === "conflict" ? "Identity conflict" : "Legacy / unassigned"} — ${scannerById(report.scanner).name}`;
}
export function unitScope(report: Report, config: Config): string | undefined {
  const identity = effectiveIdentity(report, config);
  return identity.state === "assigned" ? identity.unitId : undefined;
}
export function identityReport(
  parsed: Report,
  digest: string,
  config: UnitConfig,
  binding: ImportBinding = {},
): Report {
  if (!/^[a-f0-9]{64}$/.test(digest))
    throw new Error("A verified content digest is required before allocating identity");
  const identity = resolveIdentity(
    parsed.scanner,
    parsed.identity?.printed ?? [],
    config,
    binding,
    {
      ...(parsed.identity?.modelEvidence
        ? { modelEvidence: parsed.identity.modelEvidence.map((e) => ({ ...e })) }
        : {}),
      ...(parsed.identity?.evidenceIncomplete ? { evidenceIncomplete: true } : {}),
    },
    parsed.pages,
  );
  const namespace =
    identity.unitId ??
    (binding.sourceId
      ? `${binding.sourceId}:${binding.bindingRevision}`
      : `unassigned:${binding.unitId ?? digest}`);
  return {
    ...parsed,
    id: `report-v2-${sha256(JSON.stringify([namespace, parsed.id, digest]))}`,
    identity,
    contentDigest: digest,
    ...(binding.relativePath ? { importRelativePath: binding.relativePath } : {}),
  };
}
export function bindingIsCurrent(config: Config, binding: ImportBinding): boolean {
  if (!binding.sourceId)
    return (
      !binding.unitId || Boolean(config.units?.some((u) => u.id === binding.unitId && !u.retired))
    );
  return config.sources.some(
    (s) =>
      s.id === binding.sourceId &&
      s.unitId === binding.unitId &&
      s.bindingRevision === binding.bindingRevision,
  );
}
export function assignment(config: Config, report: Report, unitId: string): UnitConfig {
  const next = normalizeConfig(config),
    unit = next.units.find((u) => u.id === unitId && !u.retired && !u.provisional);
  if (!unit || unit.model !== report.scanner)
    throw new Error("Choose a compatible physical scanner");
  validateAssignmentEvidence(report, unit, next.units, next.identifierMappings);
  return normalizeConfig({
    ...next,
    assignments: {
      ...next.assignments,
      [report.id]: { unitId, model: report.scanner, basis: "operator" },
    },
  });
}
/** Registry edits cannot rewrite historical units; omitted units remain visible as retired. */
export function reconcileConfig(
  previous: UnitConfig,
  input: Config,
  reports: Report[],
): UnitConfig {
  const next = normalizeConfig(input);
  validateUnitTransition(previous, next);
  const oldUnits = new Map(previous.units.map((u) => [u.id, u]));
  for (const unit of next.units) {
    const old = oldUnits.get(unit.id);
    if (
      old &&
      ((!old.provisional && old.model !== unit.model) || old.archiveRoot !== unit.archiveRoot)
    )
      throw new Error(
        "A scanner's model and archive root are immutable; add a new scanner instead",
      );
  }
  const units = [
    ...next.units,
    ...previous.units
      .filter((u) => !next.units.some((n) => n.id === u.id))
      .map((u) => ({ ...u, retired: true })),
  ];
  const sources = next.sources.map((source) => {
    const old = previous.sources.find((s) => s.id === source.id);
    if (!old) return source;
    const changed =
      source.unitId !== old.unitId || source.path !== old.path || source.kind !== old.kind;
    return { ...source, bindingRevision: old.bindingRevision! + (changed ? 1 : 0) };
  });
  const assignments = { ...previous.assignments, ...next.assignments };
  const identifierMappings = [
    ...next.identifierMappings,
    ...previous.identifierMappings
      .filter((old) => !next.identifierMappings.some((m) => m.id === old.id))
      .map((old) => ({ ...old, status: "retired" as const })),
  ];
  for (const r of reports) {
    const a = Object.hasOwn(assignments, r.id) ? assignments[r.id] : undefined;
    if (a)
      validateAssignmentEvidence(
        r,
        units.find((u) => u.id === a.unitId)!,
        units,
        identifierMappings,
      );
    if (a && a.model !== r.scanner)
      throw new Error("Identity assignment conflicts with a saved report model");
  }
  const projected = units.map((u) => {
    const { serial: _serial, systemId: _systemId, ...metadata } = u;
    return { ...metadata, ...identifierAliases(u, identifierMappings) };
  });
  return normalizeConfig({ ...next, units: projected, sources, assignments, identifierMappings });
}
