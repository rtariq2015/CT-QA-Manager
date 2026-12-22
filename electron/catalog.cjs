const fs = require("fs");
const path = require("path");
const { createHash, randomUUID } = require("crypto");

const hash = (value) => createHash("sha256").update(value).digest("hex");
const validKey = /^[a-f0-9]{64}$/;
const scanners = new Set(["xcite", "flash", "edge", "drive"]);
const reportTypes = new Set(["Daily", "Monthly", "Other"]);
const printedStatuses = new Set(["OK", "NOT OK", "Aborted", "Not available"]);

function validTimestamp(date, time) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function validMeasurement(reading) {
  return reading && typeof reading.metric === "string" && typeof reading.context === "string" && typeof reading.unit === "string" &&
    Number.isFinite(reading.value) && Number.isFinite(reading.lower) && Number.isFinite(reading.upper) && reading.lower <= reading.upper &&
    (reading.baseline === null || Number.isFinite(reading.baseline)) && Number.isInteger(reading.page) && reading.page > 0 &&
    (reading.referenceTest === undefined || typeof reading.referenceTest === "boolean");
}

function validReport(report) {
  return report && typeof report.id === "string" && typeof report.fileName === "string" && scanners.has(report.scanner) &&
    reportTypes.has(report.type) && reportTypes.has(report.suggested) &&
    validTimestamp(report.date, report.time) && Number.isSafeInteger(report.pages) && report.pages > 0 &&
    Array.isArray(report.measurements) && report.measurements.every(validMeasurement) &&
    (report.printedStatus === undefined || printedStatuses.has(report.printedStatus)) &&
    (report.printedSections === undefined || (Array.isArray(report.printedSections) && report.printedSections.every((section) =>
      section && typeof section.label === "string" && printedStatuses.has(section.status) && Number.isInteger(section.page)))) &&
    (report.extractionNotes === undefined || (Array.isArray(report.extractionNotes) && report.extractionNotes.every((note) => typeof note === "string")));
}

function createCatalog(libraryRoot, persistence = () => null) {
  const directory = () => path.join(libraryRoot(), ".catalog");
  let records, loadedStorage, loadedGeneration;
  const loadedBytes = new Map();
  // Lookup only: every match is re-read from `records` and verified before use.
  const bySource = new Map(),
    byScope = new Map(),
    byDigest = new Map();
  let damaged = false;
  // Every save replaces the record object, so each version is checked exactly once.
  const identityChecked = new WeakSet();

  function eachIndexEntry(item, visit) {
    for (const source of Object.values(item.sources ?? {})) visit(bySource, source);
    for (const scope of item.scopedSources ?? []) visit(byScope, scope);
    if (typeof item.digest === "string") visit(byDigest, item.digest);
  }
  function indexRecord(key, item) {
    eachIndexEntry(item, (index, value) => {
      const keys = index.get(value);
      if (keys) keys.add(key);
      else index.set(value, new Set([key]));
    });
  }
  function unindexRecord(key, item) {
    eachIndexEntry(item, (index, value) => {
      const keys = index.get(value);
      keys?.delete(key);
      if (keys && !keys.size) index.delete(value);
    });
  }

  function load() {
    const storage = persistence(), generation = storage?.generation();
    if (records && (storage !== loadedStorage || generation !== loadedGeneration)) {
      records = undefined; loadedBytes.clear(); bySource.clear(); byScope.clear(); byDigest.clear(); damaged = false;
    }
    if (records) return records;
    const found = new Map();
    const artifacts = storage ? storage.entries() : fs.existsSync(directory())
      ? fs.readdirSync(directory(), { withFileTypes: true }).filter(e => e.isFile()).map(e => ({ name: e.name, bytes: () => fs.readFileSync(path.join(directory(), e.name)) })) : [];
    for (const artifact of artifacts) {
      if (!validKey.test(artifact.name.slice(0, -5)) || !artifact.name.endsWith(".json")) continue;
      try {
        const raw = typeof artifact.bytes === "function" ? artifact.bytes() : artifact.bytes;
        const item = JSON.parse(raw);
        if (item.version !== 1 || !validReport(item.report) || typeof item.path !== "string" || artifact.name !== `${hash(item.report.id)}.json`) { damaged = true; continue; }
        const key = hash(item.report.id); found.set(key, item); loadedBytes.set(artifact.name, raw); indexRecord(key, item);
      } catch { damaged = true; }
    }
    loadedStorage = storage; loadedGeneration = generation; records = found; return records;
  }

  function localPdf(record) {
    if (!record) return undefined;
    try {
      const root = fs.realpathSync(libraryRoot());
      const file = fs.realpathSync(path.resolve(root, record.path));
      const relative = path.relative(root, file);
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative) || !relative.toLowerCase().endsWith(".pdf")) return undefined;
      return fs.statSync(file).isFile() ? file : undefined;
    } catch { return undefined; }
  }

  function save({ reportId, report, target, bytes, source, binding }, prepareOnly = false) {
    if (typeof reportId !== "string") return;
    const index = load();
    const key = hash(reportId);
    const previous = index.get(key);
    const metadata = report ?? previous?.report;
    if (!metadata || metadata.id !== reportId) return;
    if (!validReport(metadata)) throw new Error("Invalid report metadata");
    const digest = hash(bytes);
    const sources = previous?.digest === digest ? { ...previous.sources } : {};
    if (typeof source === "string" && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(source)) {
      sources[sources[source.slice(0,64)]&&sources[source.slice(0,64)]!==source?source:source.slice(0,64)] = source;
    }
    const entry = {
      version: 1, report: { ...metadata, originalUrl: undefined },
      occurrences:[...(previous?.occurrences??[]).filter(o=>!(o.source===source&&o.sourceId===binding?.sourceId&&o.bindingRevision===binding?.bindingRevision)),...(source&&binding?.sourceId?[{source,sourceId:binding.sourceId,unitId:binding.unitId,bindingRevision:binding.bindingRevision,relativePath:binding.relativePath??null}]:[])],
      scopedSources:[...new Set([...(previous?.scopedSources??[]),...(binding?.sourceId&&source?[hash(JSON.stringify([binding.sourceId,binding.unitId,binding.bindingRevision,source]))]:[])])],
      path: path.relative(libraryRoot(), target), digest, sources,
    };
    const storage = persistence();
    if (prepareOnly) {
      if (!storage) throw Error("SQLite archive unavailable");
      storage.prepare(key, entry);
      return;
    }
    if (storage) storage.put(key, entry);
    else {
      fs.mkdirSync(directory(), { recursive: true });
      const temporary = path.join(directory(), `${randomUUID()}.tmp`);
      try {
        fs.writeFileSync(temporary, JSON.stringify(entry), { flag: "wx" });
        fs.renameSync(temporary, path.join(directory(), `${key}.json`));
      } finally { fs.rmSync(temporary, { force: true }); }
    }
    loadedStorage = storage; loadedGeneration = storage?.generation();
    if (previous) unindexRecord(key, previous);
    indexRecord(key, entry);
    index.set(key, entry);
    loadedBytes.set(`${key}.json`, Buffer.from(JSON.stringify(entry)));
  }

  const verifiedPdf = (record, file = localPdf(record)) => {
    if (!file) return false;
    try {
      return createHash("sha256").update(fs.readFileSync(file)).digest("hex") === record.digest;
    } catch {
      return false;
    }
  };
  const scopeKey = (source, binding) =>
    hash(JSON.stringify([binding.sourceId, binding.unitId, binding.bindingRevision, source]));
  // Each actual record appears once, including exact historical occurrences
  // that must not be hidden by a healthy current binding.
  function recordsForSource(source, binding) {
    const index = load();
    const keys = [
      ...(byScope.get(scopeKey(source, binding)) ?? []),
      ...(bySource.get(source) ?? []),
    ];
    return [...new Set(keys)].map((key) => index.get(key));
  }
  function scopedSourceStatus(source, binding) {
    const key = scopeKey(source, binding);
    const matches = recordsForSource(source, binding);
    if (!matches.length) return { state: "unseen" };
    const reportIds = matches.map((item) => item.report.id);
    let reason;
    for (const item of matches) {
      if (!item.scopedSources?.includes(key)) {
        reason = "source-binding-unverified";
        continue;
      }
      if (typeof item.digest !== "string" || !validKey.test(item.digest))
        reason ??= "archive-digest-unavailable";
      else {
        const file = localPdf(item);
        if (!file) reason ??= "archive-unavailable";
        else if (!verifiedPdf(item, file)) reason ??= "archive-content-unverified";
      }
    }
    return reason ? { state: "unverified", reason, reportIds } : { state: "verified", reportIds };
  }
  /**
   * Records written before 5.9 (or under an earlier folder setting) do not say which
   * scanner folder their PDF came from. Link them only when the PDF being read now, the
   * saved copy and the recorded digest are the same bytes and nothing on record points to
   * another scanner. Adds where the PDF was seen; the report, filing, scanner assignment
   * and saved copy stay exactly as they were.
   */
  function linkSavedSource({ source, bytes, binding, config, validateEvidence }) {
    const index = load();
    const digest = hash(bytes);
    const recorded = recordsForSource(source, binding);
    const unit = config.units.find((u) => u.id === binding.unitId);
    const assignedUnit = (item) =>
      config.assignments?.[item.report.id]?.unitId ??
      (item.report.identity?.state === "assigned" ? item.report.identity.unitId : undefined);
    // Same bytes at a new or touched path. Newer and assigned reports keep the ordinary import.
    const moved = recorded.length
      ? []
      : [...(byDigest.get(digest) ?? [])].map((id) => index.get(id));
    if (moved.some((item) => item.report.id.startsWith("report-v2-") || assignedUnit(item)))
      return { state: "unseen" };
    const matches = recorded.length ? recorded : moved;
    if (!matches.length) return { state: "unseen" };
    const reportIds = matches.map((item) => item.report.id);
    const refuse = (reason) =>
      recorded.length ? { state: "unverified", reason, reportIds } : { state: "unseen" };
    if (!unit || unit.retired || unit.provisional) return refuse("scanner-unconfirmed");
    for (const item of matches) {
      const assigned = assignedUnit(item);
      if (
        assigned
          ? assigned !== binding.unitId
          : item.report.identity?.state === "conflict" ||
            item.occurrences?.some((o) => o.unitId !== binding.unitId)
      )
        return refuse("another-scanner");
      try {
        validateEvidence(item.report, unit, config.units, config.identifierMappings);
      } catch {
        return refuse("another-scanner");
      }
      if (typeof item.digest !== "string" || !validKey.test(item.digest))
        return refuse("archive-digest-unavailable");
      const file = localPdf(item);
      if (!file) return refuse("archive-unavailable");
      if (!verifiedPdf(item, file)) return refuse("archive-content-unverified");
      if (item.digest !== digest) return refuse("source-differs");
    }
    for (const item of matches) {
      const target = path.resolve(libraryRoot(), item.path);
      save({ reportId: item.report.id, target, bytes, source, binding });
    }
    return scopedSourceStatus(source, binding);
  }
  // Native capture receives only bounded, stable, engine-owned artifacts. It
  // must never call load()/reports() to manufacture a fresh cache snapshot.
  function strictInventory(artifacts) {
    const blockers = [], entries = [], disk = new Map();
    const known = (v, fields) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every(k => fields.includes(k));
    const reportFields = ["id","scanner","date","time","fileName","sizeKb","type","suggested","confidence","needsReview","measurements","pages","identity","contentDigest","importRelativePath","contentVariantOf","program","parserRevision","autoFiled","printedStatus","printedSections","software","extractionNotes","extractionIncomplete","source"];
    const measurementFields = ["metric","context","value","unit","lower","upper","baseline","page","tube","slice","mode","kv","kernel","referenceDate","referenceTest","limitSource"];
    // Shape checks only: no defaults, identity matching or graph inference.
    const own = (v,k,check) => !Object.hasOwn(v,k) || check(v[k]);
    const text = (v,max=4096,empty=false) => typeof v === "string" && v.length<=max && (empty || v.length>0);
    const integer = v => Number.isSafeInteger(v) && v>0;
    const boolean = v => typeof v === "boolean";
    const digest = v => typeof v === "string" && validKey.test(v);
    const list = (v,max,check) => Array.isArray(v) && v.length<=max && v.every(check);
    const fingerprint = v => typeof v === "string" && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(v);
    const provenance = v => known(v,["kind","confirmedAt","contentDigest","page","ruleId"]) &&
      ["legacy-configured","operator-entered","printed-confirmed"].includes(v.kind) &&
      own(v,"confirmedAt",x=>text(x,64) && Number.isFinite(Date.parse(x))) && own(v,"contentDigest",digest) && own(v,"page",integer) && own(v,"ruleId",x=>text(x,80));
    const observation = v => known(v,["kind","value","page","model","ruleId"]) &&
      ["serial","systemId","model"].includes(v.kind) && text(v.value,200) && integer(v.page) &&
      own(v,"model",x=>scanners.has(x)) && own(v,"ruleId",x=>text(x,80));
    const identityShape = v => known(v,["state","printed","unitId","archiveRoot","sourceId","bindingRevision","intendedUnitId","basis","mappingRefs","modelEvidence","evidenceIncomplete"]) &&
      ["assigned","unassigned","conflict"].includes(v.state) && list(v.printed,64,observation) &&
      ["unitId","archiveRoot","sourceId","intendedUnitId"].every(k=>own(v,k,x=>text(x))) &&
      own(v,"bindingRevision",integer) && own(v,"basis",x=>["source","printed","operator"].includes(x)) && own(v,"evidenceIncomplete",boolean) &&
      own(v,"modelEvidence",x=>list(x,32,observation)) &&
      own(v,"mappingRefs",x=>list(x,10000,r=>known(r,["id","revision","provenance"]) && text(r.id) && integer(r.revision) && own(r,"provenance",provenance)));
    const readingShape = v => known(v,measurementFields) && integer(v.page) &&
      ["metric","context","unit"].every(k=>typeof v[k]==="string") &&
      own(v,"tube",x=>x==="A"||x==="B") && ["slice","kv"].every(k=>own(v,k,x=>typeof x==="number"&&Number.isFinite(x))) &&
      ["mode","kernel"].every(k=>own(v,k,x=>text(x,512,true))) &&
      own(v,"referenceDate",x=>typeof x==="string"&&validTimestamp(x,"00:00")) && own(v,"referenceTest",boolean) && own(v,"limitSource",x=>x==="printed");
    const optionalReportShape = r =>
      own(r,"sizeKb",v=>typeof v==="number"&&Number.isFinite(v)&&v>=0) && own(r,"confidence",v=>["certain","likely","uncertain"].includes(v)) && own(r,"needsReview",boolean) &&
      own(r,"contentDigest",digest) && own(r,"software",v=>text(v,512)) && own(r,"importRelativePath",v=>text(v,4096,true)) &&
      own(r,"contentVariantOf",v=>list(v,1000,x=>text(x)) && new Set(v).size===v.length) &&
      own(r,"program",v=>["daily","monthly","constancy","other","unknown"].includes(v)) &&
      own(r,"parserRevision",v=>Number.isSafeInteger(v)&&v>=0&&v<=2) && own(r,"autoFiled",boolean) && own(r,"extractionIncomplete",boolean) &&
      own(r,"printedStatus",v=>printedStatuses.has(v)) && own(r,"source",v=>v==="uploaded") &&
      own(r,"extractionNotes",v=>list(v,1000,x=>text(x,4096,true))) &&
      own(r,"printedSections",v=>list(v,10000,x=>known(x,["label","status","page"]) && text(x.label,512) && printedStatuses.has(x.status) && integer(x.page))) &&
      own(r,"identity",identityShape) && r.measurements.every(readingShape);
    const occurrenceShape = v => known(v,["source","sourceId","unitId","bindingRevision","relativePath"]) && fingerprint(v.source) &&
      ["sourceId","unitId"].every(k=>own(v,k,x=>text(x))) && own(v,"bindingRevision",integer) && own(v,"relativePath",x=>x===null||text(x,4096,true));
    for (const artifact of artifacts) {
      if (!/^[a-f0-9]{64}\.json$/.test(artifact.name)) { blockers.push("catalog-unknown-member"); continue; }
      disk.set(artifact.name, artifact.bytes);
      let item;
      try { item = JSON.parse(artifact.bytes); } catch { blockers.push("catalog-damaged"); continue; }
      if (!known(item,["version","report","path","digest","sources","occurrences","scopedSources"]) ||
          item.version !== 1 || !validReport(item.report) || !known(item.report,reportFields) || !optionalReportShape(item.report) ||
          !item.report.measurements.every(m=>known(m,measurementFields)) ||
          (item.report.printedSections && !item.report.printedSections.every(v=>known(v,["label","status","page"]))) ||
          (Object.hasOwn(item.report,"identity") && (!known(item.report.identity,["state","printed","unitId","archiveRoot","sourceId","bindingRevision","intendedUnitId","basis","mappingRefs","modelEvidence","evidenceIncomplete"]) ||
            !Array.isArray(item.report.identity.printed) ||
            (Object.hasOwn(item.report.identity,"modelEvidence") && !Array.isArray(item.report.identity.modelEvidence)) ||
            (Object.hasOwn(item.report.identity,"mappingRefs") && !Array.isArray(item.report.identity.mappingRefs)) ||
            ![...(item.report.identity.printed??[]),...(item.report.identity.modelEvidence??[])].every(v=>known(v,["kind","value","page","model","ruleId"])) ||
            !(item.report.identity.mappingRefs??[]).every(v=>known(v,["id","revision","provenance"]) && (!Object.hasOwn(v,"provenance") || known(v.provenance,["kind","confirmedAt","contentDigest","page","ruleId"]))))) ||
          typeof item.path !== "string" || !digest(item.digest) || artifact.name !== hash(item.report.id)+".json" ||
          (Object.hasOwn(item,"occurrences") && (!Array.isArray(item.occurrences) || !item.occurrences.every(occurrenceShape))) ||
          (Object.hasOwn(item,"scopedSources") && (!Array.isArray(item.scopedSources) || !item.scopedSources.every(v=>typeof v === "string" && validKey.test(v)))) ||
          (item.sources !== undefined && (!known(item.sources,Object.keys(item.sources??{})) || !Object.entries(item.sources).every(([k,v])=>typeof v==="string" && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(v) && (k===v || k===v.slice(0,64)))))) {
        blockers.push("catalog-unsupported-metadata"); continue;
      }
      entries.push({ key: artifact.name.slice(0,-5), record: item });
    }
    const parsed = new Map(entries.map(item=>[item.key,item.record]));
    if (records && (disk.size !== loadedBytes.size || [...loadedBytes].some(([name, bytes])=>!disk.get(name)?.equals(bytes)) ||
        parsed.size !== records.size || [...records].some(([key,item])=>JSON.stringify(item)!==JSON.stringify(parsed.get(key)))))
      blockers.push("catalog-cache-stale");
    return { entries, blockers };
  }
  return {
    strictInventory,
    save,
    assertReady() {
      load();
      if (damaged) throw new Error("Catalog metadata needs recovery; automatic scans are paused");
    },
    // A path match affects ordering only. Never substitute it for a fingerprint.
    knownPaths() {
      load();
      const paths = new Set();
      for (const source of bySource.keys()) paths.add(source.slice(0, 64));
      return (file, fingerprint) => fingerprint
        ? bySource.has(fingerprint)
        : paths.has(hash(path.normalize(file)));
    },
    hasSource(source) {
      const index = load();
      return [...(bySource.get(source) ?? [])].some((key) => verifiedPdf(index.get(key)));
    },
    hasAnotherReference(file, reportId) {
      const relative = path.relative(libraryRoot(), file);
      return [...load().values()].some(
        (item) => item.report.id !== reportId && item.path === relative,
      );
    },
    fileForReport(reportId) {
      return typeof reportId === "string" ? localPdf(load().get(hash(reportId))) : undefined;
    },
    pdf(key) {
      return validKey.test(key) ? localPdf(load().get(key)) : undefined;
    },
    importCandidate(incoming, assignments, url, source) {
      const all = [...load().values()];
      const incomingUnit = incoming.identity?.state === "assigned" && incoming.identity.unitId;
      const decidedUnit = (item) =>
        Boolean(
          incomingUnit &&
          assignments?.[item.report.id]?.basis === "operator" &&
          assignments?.[item.report.id]?.unitId === incomingUnit &&
          assignments[item.report.id].model === incoming.scanner &&
          item.report.scanner === incoming.scanner,
        );
      const exact = all.find((item) => item.report.id === incoming.id);
      if (exact) {
        const effectiveUnit =
          assignments?.[exact.report.id]?.unitId ?? exact.report.identity?.unitId;
        if (
          incoming.identity?.unitId &&
          effectiveUnit &&
          incoming.identity.unitId !== effectiveUnit
        )
          return {
            conflict:
              "The immutable report ID is already explicitly assigned to another physical scanner; no record replaced or duplicated",
          };
        if (!verifiedPdf(exact))
          return {
            conflict:
              "Existing archived PDF is unavailable or differs from its digest; identity/path preserved for separate recovery",
          };
        if (exact.digest !== incoming.contentDigest)
          return {
            conflict: "Existing identity has different PDF bytes; preserved original",
          };
        return {
          report: {
            ...exact.report,
            originalUrl: `${url}saved-report/${hash(exact.report.id)}.pdf`,
          },
        };
      }
      const decided = incomingUnit
        ? all.filter(
            (item) =>
              decidedUnit(item) &&
              item.digest === incoming.contentDigest &&
              item.report.fileName === incoming.fileName &&
              item.report.date === incoming.date &&
              item.report.time === incoming.time,
          )
        : [];
      if (decided.length > 1)
        return {
          conflict:
            "More than one explicitly assigned historical report matches; no first candidate selected",
        };
      if (decided.length === 1 && verifiedPdf(decided[0]))
        return {
          report: {
            ...decided[0].report,
            originalUrl: `${url}saved-report/${hash(decided[0].report.id)}.pdf`,
          },
        };
      const knownOccurrence = source
        ? all.filter(
            (item) =>
              Object.values(item.sources ?? {}).includes(source) ||
              (item.digest === incoming.contentDigest &&
                Object.keys(item.sources ?? {}).includes(source.slice(0, 64))),
          )
        : [];
      const foreign = knownOccurrence.filter(
        (item) => !incomingUnit || item.report.identity?.unitId !== incomingUnit,
      );
      if (foreign.length) {
        const approved = foreign.filter(
          (item) => item.digest === incoming.contentDigest && decidedUnit(item),
        );
        if (approved.length === 1 && verifiedPdf(approved[0]))
          return {
            report: {
              ...approved[0].report,
              originalUrl: `${url}saved-report/${hash(approved[0].report.id)}.pdf`,
            },
          };
        return {
          conflict:
            "This source occurrence already belongs to a historical report under another or unresolved unit. No record was relabelled or duplicated",
        };
      }
      // A renamed copy gets a different parser ID. Reuse the original ID and
      // filing only after checking source provenance and the archived bytes.
      if (incomingUnit && validKey.test(incoming.contentDigest)) {
        const copies = all.filter(
          (item) =>
            item.report.id.startsWith("report-v2-") &&
            item.digest === incoming.contentDigest &&
            item.report.scanner === incoming.scanner &&
            item.report.date === incoming.date &&
            item.report.time === incoming.time &&
            (assignments?.[item.report.id]
              ? decidedUnit(item)
              : item.report.identity?.state === "assigned" &&
                item.report.identity.unitId === incomingUnit),
        );
        if (copies.length > 1)
          return { conflict: "Several saved reports match these bytes and scanner. Existing filings were preserved." };
        if (copies.length === 1) {
          const copy = copies[0];
          if (!verifiedPdf(copy))
            return { conflict: "The matching archived PDF could not be verified. No duplicate was created." };
          return {
            report: {
              ...copy.report,
              originalUrl: `${url}saved-report/${hash(copy.report.id)}.pdf`,
            },
          };
        }
      }
      if (
        incoming.identity?.state !== "assigned" &&
        all.some(
          (item) =>
            item.report.scanner === incoming.scanner &&
            item.digest === incoming.contentDigest &&
            item.report.fileName === incoming.fileName &&
            item.report.date === incoming.date &&
            item.report.time === incoming.time,
        )
      )
        return {
          conflict:
            "Existing report has matching bytes but physical identity is unresolved. Select or assign the existing physical scanner; no duplicate created",
        };
      const legacy = all.filter(
        (item) =>
          !item.report.id.startsWith("report-v2-") &&
          item.report.scanner === incoming.scanner &&
          (item.digest === incoming.contentDigest ||
            (item.report.fileName === incoming.fileName &&
              item.report.date === incoming.date &&
              item.report.time === incoming.time)),
      );
      if (legacy.length) {
        const reliable = legacy.filter(
          (item) => item.digest === incoming.contentDigest && decidedUnit(item),
        );
        if (reliable.length === 1 && verifiedPdf(reliable[0]))
          return {
            report: {
              ...reliable[0].report,
              originalUrl: `${url}saved-report/${hash(reliable[0].report.id)}.pdf`,
            },
          };
        return {
          conflict:
            "Legacy report may match this PDF. Assign the existing report to its physical scanner before reimport; no record replaced or duplicated",
        };
      }
      const variants = all
        .filter(
          (item) =>
            (assignments?.[item.report.id]?.unitId ?? item.report.identity?.unitId) ===
              incoming.identity?.unitId &&
            incoming.identity?.unitId &&
            item.report.scanner === incoming.scanner &&
            item.report.fileName === incoming.fileName &&
            item.report.date === incoming.date &&
            item.report.time === incoming.time &&
            item.digest !== incoming.contentDigest,
        )
        .map((item) => item.report.id);
      return variants.length ? { contentVariantOf: variants } : {};
    },
    /** The one report these IDs name, when it was saved without saying which scanner it is from. */
    unplacedReport(reportIds, assignments) {
      const item = reportIds.length === 1 ? load().get(hash(reportIds[0])) : undefined;
      return item &&
        !assignments?.[item.report.id] &&
        (item.report.identity?.state ?? "unassigned") === "unassigned"
        ? item.report.id
        : undefined;
    },
    hasScopedSource(source, binding) {
      return scopedSourceStatus(source, binding).state === "verified";
    },
    scopedSourceStatus,
    linkSavedSource,
    /** Whether a saved report was read from exactly these bytes and its copy is in the library. */
    hasSavedCopy(digest) {
      const index = load();
      return [...(byDigest.get(digest) ?? [])].some((key) => Boolean(localPdf(index.get(key))));
    },
    /** Every saved report, or only those whose content has this digest. */
    reports(url, digest) {
      return [...load()]
        .filter(
          ([, item]) =>
            digest === undefined || item.digest === digest || item.report.contentDigest === digest,
        )
        .map(([key, item]) => ({
          ...item.report,
          originalUrl: localPdf(item) ? `${url}saved-report/${key}.pdf` : undefined,
        }));
    },
    /** Refuses when any saved report carries invalid printed-identity evidence. */
    checkIdentities(validate) {
      for (const item of load().values()) {
        if (identityChecked.has(item)) continue;
        validate(item.report.identity, item.report.scanner, item.report.pages);
        identityChecked.add(item);
      }
    },
  };
}

function sourceFingerprint(file, stat) {
  const key = hash(path.normalize(file));
  const stamp = hash(JSON.stringify([stat.size, stat.mtimeMs, stat.ctimeMs]));
  return `${key}:${stamp}`;
}

module.exports = { createCatalog, sourceFingerprint };
