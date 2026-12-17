const ids = require("./fs-identity.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");

const LIMIT = 2 * 1024 * 1024;
const expired = () => new Error("Setup selection or plan changed; select and preview again");
const pending = () => new Error("Folder setup recovery is pending; writes and scans remain paused");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const uuid = (value) => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
const bounded = (value) =>
  value === null || (typeof value === "string" && Buffer.byteLength(value) <= LIMIT);
const same = ids.same;
const identity = ids.identity;

function overlap(a, b) {
  const r = path.relative(a, b);
  const s = path.relative(b, a);
  const below = (v) => !v || (v !== ".." && !v.startsWith(".." + path.sep) && !path.isAbsolute(v));
  return below(r) || below(s);
}
function directory(file) {
  if (!path.isAbsolute(file) || file.startsWith("\\\\")) throw expired();
  const full = path.resolve(file);
  if (full !== file) throw expired();
  let current = path.parse(full).root;
  for (const part of path.relative(current, full).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = ids.lstatSync(current);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      path.relative(current, fs.realpathSync(current))
    )
      throw new Error("Aliased or unverifiable setup folder refused");
  }
  const stat = ids.lstatSync(full);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw expired();
  return { path: full, ...identity(stat) };
}
/** A network share has no local path to walk. Every scan verifies the folder again before reading. */
async function networkFolder(file) {
  const full = path.resolve(file);
  await fs.promises.readdir(full);
  return { path: full };
}
function comparison(file) {
  let current = path.resolve(file),
    suffix = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...suffix.reverse());
    } catch (e) {
      if (e.code !== "ENOENT" || path.dirname(current) === current)
        throw new Error("Folder overlap could not be verified");
      suffix.push(path.basename(current));
      current = path.dirname(current);
    }
  }
}
function recheck(record) {
  if (!same(record, directory(record.path))) throw expired();
}
function boundedRead(file, maximum = LIMIT) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = ids.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximum) throw pending();
    const bytes = Buffer.alloc(maximum + 1);
    let size = 0,
      read;
    while (size <= maximum && (read = fs.readSync(fd, bytes, size, maximum + 1 - size, null)))
      size += read;
    if (
      size > maximum ||
      size !== stat.size ||
      !same(identity(stat), identity(ids.lstatSync(file)))
    )
      throw pending();
    return bytes.subarray(0, size).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}
function snapshot(value) {
  if (
    !value ||
    Object.keys(value).sort().join() !== "filings,settings" ||
    !bounded(value.settings) ||
    !bounded(value.filings)
  )
    throw pending();
  const f = JSON.parse(value.filings ?? "{}");
  if (
    !f ||
    typeof f !== "object" ||
    Array.isArray(f) ||
    Object.values(f).some((v) => !["Daily", "Monthly", "Other"].includes(v))
  )
    throw pending();
  return value;
}
function sameSnapshot(a, b) {
  return a.settings === b.settings && a.filings === b.filings;
}
/** Positive local filesystem evidence only. Unsupported platforms/types cannot create managed intake. */
async function localStorageKind(base) {
  if (process.platform !== "linux") return "unknown";
  const type = fs.statfsSync(base).type;
  if ([0x6969, 0x517b, 0xff534d42, 0xfe534d42].includes(type)) return "remote";
  return [0xef53, 0x58465342, 0x9123683e, 0x01021994].includes(type) ? "local" : "unknown";
}

/** A native half of the existing settings journal. All cleanup authority comes from recorded ownership. */
function createSetupStore({
  journalPath,
  settings,
  libraryRoot,
  appBase,
  protectedPaths,
  schema,
  picker,
  locality = localStorageKind,
  drain = async () => {},
  hasLeases = () => false,
  fault = () => {},
  requesterLive = () => true,
}) {
  const selections = new Map(),
    plans = new Map();
  let busy = false,
    liveOwner;
  const exists = () => {
    try {
      ids.lstatSync(journalPath());
      return true;
    } catch (e) {
      if (e.code === "ENOENT") return false;
      throw pending();
    }
  };
  const assertAvailable = () => {
    if (busy || exists()) throw pending();
  };
  function durableParent() {
    const parent = directory(path.dirname(journalPath()));
    let fd;
    try {
      fd = fs.openSync(parent.path, "r");
      fs.fsyncSync(fd);
      recheck(parent);
      return parent;
    } catch {
      throw new Error(
        "Folder setup unavailable: required directory synchronization could not be verified",
      );
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  function write(record, initial = false) {
    fault("before-journal", record);
    const parent = durableParent();
    if (!initial && record._raw !== undefined && boundedRead(journalPath()) !== record._raw)
      throw pending();
    const text = JSON.stringify(record);
    if (Buffer.byteLength(text) > LIMIT) throw pending();
    if (initial && exists()) throw pending();
    const temporary = journalPath() + "." + randomUUID() + ".tmp";
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      recheck(parent);
      // Existing records must still be the exact state last read, checked by each operation.
      if (initial) fs.linkSync(temporary, journalPath());
      else fs.renameSync(temporary, journalPath());
      const dir = fs.openSync(parent.path, "r");
      try {
        fs.fsyncSync(dir);
      } finally {
        fs.closeSync(dir);
      }
      Object.defineProperty(record, "_raw", { value: text, writable: true, configurable: true });
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  const changedSources = (previous, target) =>
    target.sources.filter(
      (source) =>
        source.path.trim() &&
        !previous.sources.some((old) => old.id === source.id && old.path === source.path),
    );
  async function validateRecord(record) {
    if (
      !record ||
      record.version !== 1 ||
      !uuid(record.id) ||
      !["pending", "committed"].includes(record.decision) ||
      !bounded(record.nativePre) ||
      typeof record.nativeTarget !== "string" ||
      !bounded(record.nativeTarget) ||
      !Array.isArray(record.roots) ||
      record.roots.length > 33 ||
      !Array.isArray(record.bases) ||
      record.bases.length > 16 ||
      !Array.isArray(record.selected) ||
      record.selected.length > 16
    )
      throw pending();
    snapshot(record.pre);
    snapshot(record.target);
    const rules = await schema();
    const target = rules.fromSettingsJson(record.nativeTarget);
    if (record.nativePre !== null) rules.fromSettingsJson(record.nativePre);
    if (record.pre.settings !== null) rules.validateConfig(JSON.parse(record.pre.settings));
    if (
      JSON.stringify(rules.validateConfig(JSON.parse(record.target.settings))) !==
        record.target.settings ||
      rules.toSettingsJson(JSON.parse(record.target.settings)) !== record.nativeTarget ||
      record.target.filings !== record.pre.filings
    )
      throw pending();
    if (record.digest !== hash(record.nativeTarget)) throw pending();
    const previous =
      record.nativePre === null
        ? { units: [], sources: [] }
        : rules.fromSettingsJson(record.nativePre);
    const additions = target.units.filter((u) => !previous.units.some((old) => old.id === u.id));
    const archived = record.roots.filter((r) => r.kind === "archive");
    if (
      archived.length !== additions.length ||
      new Set(record.roots.map((r) => rules.folderPathKey(r.path))).size !== record.roots.length ||
      additions.some((u) => !archived.some((r) => r.unitId === u.id))
    )
      throw pending();
    for (const source of changedSources(previous, target)) {
      if (
        !record.selected.some((b) => b.path === source.path) &&
        !record.roots.some(
          (r) =>
            r.kind === "intake" &&
            r.sourceId === source.id &&
            record.selected.some((b) => b.path === r.parent?.path),
        )
      )
        throw pending();
    }
    for (const base of [...record.bases, ...record.selected]) {
      if (!base || !path.isAbsolute(base.path) || !ids.valid(base)) throw pending();
    }
    for (const root of record.roots) {
      if (
        !root ||
        !["planned", "creating", "owned", "cleaned", "removed"].includes(root.phase) ||
        !["intake", "archive", "bootstrap"].includes(root.kind)
      )
        throw pending();
      const unit = target.units.find((u) => u.id === root.unitId);
      const expected =
        root.kind === "bootstrap"
          ? libraryRoot()
          : root.kind === "archive"
            ? unit && path.join(libraryRoot(), unit.archiveRoot)
            : unit &&
              target.sources.find((s) => s.id === root.sourceId && s.unitId === unit.id)?.path;
      if (
        !expected ||
        expected !== root.path ||
        root.path !== path.resolve(root.path) ||
        !root.parent ||
        root.parent.path !== path.dirname(root.path)
      )
        throw pending();
      if (
        root.kind === "intake" &&
        !record.bases.some((b) => b.path === root.parent.path && same(b, root.parent))
      )
        throw pending();
      if (root.kind === "bootstrap" && root.parent.path !== appBase()) throw pending();
      if (root.kind === "archive" && root.parent.path !== libraryRoot()) throw pending();
      if (root.phase === "owned" || root.phase === "cleaned") {
        for (const id of [root.identity, root.markerIdentity, root.probeIdentity])
          if (!ids.valid(id)) throw pending();
      }
    }
  }
  async function load() {
    if (!exists()) return null;
    const raw = boundedRead(journalPath()),
      record = JSON.parse(raw);
    await validateRecord(record);
    if (boundedRead(journalPath()) !== raw) throw pending();
    Object.defineProperty(record, "_raw", { value: raw, writable: true, configurable: true });
    return record;
  }
  const marker = (r) => `.ctqa-setup-${r.id}.owner`;
  const probe = (r) => `.ctqa-setup-${r.id}.probe`;
  function owned(record, root) {
    if (root.phase === "creating")
      throw new Error("Setup creation ownership was interrupted; orphan preserved for recovery");
    if (root.phase === "planned" || root.phase === "removed") {
      if (fs.existsSync(root.path)) throw pending();
      return;
    }
    recheck(root.parent);
    if (!same(root.identity, directory(root.path))) throw pending();
    if (root.phase === "cleaned") {
      const expected =
        root.kind === "bootstrap"
          ? record.roots.filter((r) => r.kind === "archive").map((r) => path.basename(r.path))
          : [];
      if (fs.readdirSync(root.path).some((name) => !expected.includes(name))) throw pending();
      return;
    }
    for (const [name, id, value] of [
      [marker(record), root.markerIdentity, record.id],
      [probe(record), root.probeIdentity, record.digest],
    ]) {
      const file = path.join(root.path, name),
        st = ids.lstatSync(file);
      if (
        !st.isFile() ||
        st.isSymbolicLink() ||
        st.nlink !== 1 ||
        !same(identity(st), id) ||
        boundedRead(file, 256) !== value
      )
        throw pending();
    }
    const expected = [marker(record), probe(record)];
    if (root.kind === "bootstrap")
      expected.push(
        ...record.roots.filter((r) => r.kind === "archive").map((r) => path.basename(r.path)),
      );
    if (fs.readdirSync(root.path).some((name) => !expected.includes(name)))
      throw new Error(
        "Setup folder contains unknown contents; everything preserved and scans paused",
      );
  }
  function checkSelected(record) {
    for (const selected of record.selected) {
      recheck(selected);
      fs.accessSync(selected.path, fs.constants.R_OK);
    }
    if (boundedRead(journalPath()) !== record._raw) throw pending();
  }
  function clean(record) {
    checkSelected(record);
    fault("before-cleanup", record);
    // Validate the complete ownership set before deleting a single owned artifact.
    for (const root of record.roots) if (root.phase !== "removed") owned(record, root);
    for (const root of [...record.roots].reverse()) {
      if (root.phase === "planned" || root.phase === "removed") continue;
      if (root.phase === "cleaned") {
        if (record.decision !== "committed") throw pending();
        continue;
      }
      const names = [marker(record), probe(record)];
      for (const name of names) {
        // Record cleanup intent is deliberately not authority to assume a removed artifact after a crash.
        fs.unlinkSync(path.join(root.path, name));
        fault("artifact-unlinked", record);
      }
      if (record.decision === "committed") root.phase = "cleaned";
      else {
        fs.rmdirSync(root.path);
        root.phase = "removed";
      }
      write(record);
      fault("cleanup", record);
    }
  }
  async function operation(action) {
    if (busy) throw pending();
    busy = true;
    try {
      return await action();
    } finally {
      busy = false;
    }
  }
  const checkOwner = (owner) => {
    if (!requesterLive(owner)) throw expired();
    if (liveOwner && !requesterLive(liveOwner)) liveOwner = undefined;
    if (liveOwner && liveOwner !== owner) throw expired();
  };
  const checkLocal = (record, value) => {
    snapshot(value);
    if (!sameSnapshot(value, record.pre) && !sameSnapshot(value, record.target))
      throw new Error("Newer local settings or filings conflict with setup recovery; preserved");
  };
  return {
    assertAvailable,
    async availability() {
      try {
        if (busy || (await load()) || busy || exists()) throw pending();
      } catch {
        throw pending();
      }
    },
    revokeRequester(owner) {
      for (const [key, value] of selections) if (value.owner === owner) selections.delete(key);
      for (const [key, value] of plans) if (value.owner === owner) plans.delete(key);
      if (liveOwner === owner) liveOwner = undefined;
    },
    pending: () => busy || exists(),
    capabilities: () => ({
      existing: true,
      managed: process.platform === "linux" ? "requires-local-proof" : "unavailable",
      reason:
        "Managed creation requires positively verified local storage; Windows locality support is pending",
    }),
    async pick(owner, purpose) {
      checkOwner(owner);
      assertAvailable();
      for (const [key, value] of selections) if (value.expires < Date.now()) selections.delete(key);
      if (selections.size >= 64) throw expired();
      if (!["existing", "managed"].includes(purpose)) throw expired();
      const selected = await picker(purpose);
      checkOwner(owner);
      assertAvailable();
      if (!selected) return null;
      let base;
      if (purpose === "existing" && selected.startsWith("\\\\")) {
        base = await networkFolder(selected);
        checkOwner(owner);
        assertAvailable();
      } else {
        base = directory(selected);
        fs.accessSync(base.path, fs.constants.R_OK);
        fs.readdirSync(base.path);
      }
      const token = randomUUID();
      selections.set(token, { owner, base, purpose, expires: Date.now() + 10 * 60 * 1000 });
      return { token, path: base.path };
    },
    async preview(owner, request) {
      checkOwner(owner);
      assertAvailable();
      durableParent();
      for (const [key, value] of plans) if (value.expires < Date.now()) plans.delete(key);
      if (plans.size >= 64) throw expired();
      if (
        !request ||
        typeof request.target !== "string" ||
        !bounded(request.target) ||
        !bounded(request.expected) ||
        !Array.isArray(request.choices) ||
        request.choices.length > 16
      )
        throw expired();
      await settings.preflight(request.target, request.expected);
      checkOwner(owner);
      const rules = await schema(),
        target = rules.fromSettingsJson(request.target),
        previous =
          request.expected === null
            ? { units: [], sources: [] }
            : rules.fromSettingsJson(request.expected);
      const bases = [],
        roots = [],
        intakes = [],
        chosenSelections = [];
      checkOwner(owner);
      const appParent = directory(appBase());
      if (path.dirname(libraryRoot()) !== appParent.path) throw expired();
      let library;
      try {
        library = directory(libraryRoot());
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
        roots.push({ kind: "bootstrap", path: libraryRoot(), parent: appParent, phase: "planned" });
      }
      const configured = [...previous.sources, ...target.sources]
        .filter((s) => s.path.trim())
        .map((s) => ({ ...s, path: comparison(s.path) }));
      const protectedList = [...protectedPaths(), libraryRoot()].map(comparison);
      const sourceIds = new Set();
      for (const choice of request.choices) {
        const selection = selections.get(choice.token),
          source = target.sources.find((s) => s.id === choice.sourceId),
          unit = target.units.find((u) => u.id === source?.unitId);
        if (
          !selection ||
          selection.owner !== owner ||
          selection.expires < Date.now() ||
          !source ||
          !unit ||
          sourceIds.has(source.id)
        )
          throw expired();
        sourceIds.add(source.id);
        chosenSelections.push(selection);
        recheck(selection.base);
        const intake =
          selection.purpose === "managed"
            ? path.join(selection.base.path, unit.archiveRoot)
            : selection.base.path;
        if (source.path !== intake) throw expired();
        const unsafe =
          protectedList.some((p) => overlap(p, intake)) ||
          configured.some((s) => s.id !== source.id && overlap(s.path, intake));
        if (unsafe)
          throw new Error(
            "Selected intake overlaps a configured intake or protected application folder",
          );
        if (selection.purpose === "managed") {
          if (
            protectedList.some((p) => overlap(p, selection.base.path)) ||
            previous.sources
              .filter((s) => s.path.trim())
              .some((s) => s.id !== source.id && overlap(comparison(s.path), selection.base.path))
          )
            throw expired();
          const localKind = await locality(selection.base.path);
          checkOwner(owner);
          if (localKind !== "local")
            throw new Error(
              "Managed folder creation requires verified local storage; choose an existing folder instead",
            );
          recheck(selection.base);
          fs.accessSync(selection.base.path, fs.constants.R_OK | fs.constants.W_OK);
          if (fs.existsSync(intake))
            throw new Error("Setup child already exists; no folder was adopted or changed");
          bases.push(selection.base);
          roots.push({
            kind: "intake",
            unitId: unit.id,
            sourceId: source.id,
            path: intake,
            parent: selection.base,
            phase: "planned",
          });
        }
        intakes.push({ sourceId: source.id, path: intake });
      }
      const additions = target.units.filter((u) => !previous.units.some((old) => old.id === u.id));
      for (const unit of additions) {
        const child = path.join(libraryRoot(), unit.archiveRoot);
        if (fs.existsSync(child))
          throw new Error("Saved-library root already exists; setup will not adopt it");
        roots.push({
          kind: "archive",
          unitId: unit.id,
          path: child,
          parent: library ?? { path: libraryRoot() },
          phase: "planned",
        });
      }
      const bindingsChanged = changedSources(previous, target);
      if (!additions.length) {
        const bootstrap = roots.findIndex((root) => root.kind === "bootstrap");
        if (bootstrap >= 0) roots.splice(bootstrap, 1);
      }
      if (!additions.length && !roots.some((r) => r.kind === "intake") && !bindingsChanged.length)
        throw new Error("No new folders or changed intake bindings were planned");
      for (const source of changedSources(previous, target))
        if (!sourceIds.has(source.id))
          throw new Error("Each new or changed intake requires explicit folder selection");
      if (roots.length > 33) throw new Error("Too many setup folders; reduce pending additions");
      await validateRecord({
        version: 1,
        id: randomUUID(),
        decision: "pending",
        digest: hash(request.target),
        nativePre: request.expected,
        nativeTarget: request.target,
        pre: { settings: null, filings: null },
        target: { settings: JSON.stringify(target), filings: null },
        roots,
        bases,
        selected: chosenSelections.map((value) => value.base),
      });
      checkOwner(owner);
      await settings.preflight(request.target, request.expected);
      checkOwner(owner);
      assertAvailable();
      for (const base of bases) recheck(base);
      for (let i = 0; i < request.choices.length; i++) {
        const current = selections.get(request.choices[i].token);
        if (current !== chosenSelections[i] || current.expires < Date.now()) throw expired();
      }
      const token = randomUUID();
      plans.set(token, {
        owner,
        expires: Date.now() + 10 * 60 * 1000,
        expected: request.expected,
        target: request.target,
        digest: hash(request.target),
        bases,
        roots,
        selections: chosenSelections,
        selectionTokens: request.choices.map((c) => c.token),
        appParent,
      });
      return {
        token,
        digest: hash(request.target),
        intakes,
        archives: roots.filter((r) => r.kind === "archive").map((r) => r.path),
      };
    },
    async begin(owner, token, expected, local, digest, localTarget) {
      return operation(async () => {
        checkOwner(owner);
        if (exists()) {
          const current = await load();
          checkOwner(owner);
          if (liveOwner !== owner || plans.get(token)?.owner !== owner) throw pending();
          if (current.id === token && current.digest === digest && current.nativePre === expected)
            return { id: token };
          throw pending();
        }
        const plan = plans.get(token);
        if (
          !plan ||
          plan.owner !== owner ||
          plan.expires < Date.now() ||
          plan.expected !== expected ||
          plan.digest !== digest
        )
          throw expired();
        const checkPlan = () => {
          checkOwner(owner);
          if (plans.get(token) !== plan || plan.expires < Date.now()) throw expired();
          for (let i = 0; i < plan.selectionTokens.length; i++) {
            const current = selections.get(plan.selectionTokens[i]);
            if (
              current !== plan.selections[i] ||
              current.owner !== owner ||
              current.expires < Date.now()
            )
              throw expired();
          }
        };
        checkPlan();
        snapshot(local);
        await drain();
        checkPlan();
        if (hasLeases()) throw new Error("End active folder scans before setup");
        await settings.preflight(plan.target, expected);
        checkPlan();
        for (const selection of plan.selections) recheck(selection.base);
        recheck(plan.appParent);
        for (const base of plan.bases) {
          const kind = await locality(base.path);
          checkPlan();
          if (kind !== "local") throw expired();
        }
        await settings.preflight(plan.target, expected);
        checkPlan();
        const rules = await schema();
        if (settings.read() !== expected) throw expired();
        checkPlan();
        for (const selection of plan.selections) recheck(selection.base);
        if (local.settings !== null) rules.validateConfig(JSON.parse(local.settings));
        const targetLocal = localTarget ?? JSON.stringify(rules.fromSettingsJson(plan.target));
        if (
          typeof targetLocal !== "string" ||
          !bounded(targetLocal) ||
          rules.toSettingsJson(JSON.parse(targetLocal)) !== plan.target
        )
          throw expired();
        const record = {
          version: 1,
          id: token,
          decision: "pending",
          digest,
          nativePre: expected,
          nativeTarget: plan.target,
          pre: local,
          target: {
            settings: targetLocal,
            filings: local.filings,
          },
          bases: plan.bases,
          selected: plan.selections.map((s) => s.base),
          roots: structuredClone(plan.roots),
        };
        await validateRecord(record);
        checkPlan();
        if (settings.read() !== expected) throw expired();
        for (const selection of plan.selections) recheck(selection.base);
        liveOwner = owner;
        write(record, true);
        fault("intent", record);
        for (const root of record.roots) {
          recheck(root.parent);
          root.phase = "creating";
          write(record);
          fault("creating", record);
          fs.mkdirSync(root.path, { mode: 0o700 });
          fault("mkdir", record);
          root.identity = identity(ids.lstatSync(root.path));
          const m = path.join(root.path, marker(record)),
            p = path.join(root.path, probe(record));
          fs.writeFileSync(m, record.id, { flag: "wx", mode: 0o600 });
          fs.writeFileSync(p, record.digest, { flag: "wx", mode: 0o600 });
          root.markerIdentity = identity(ids.lstatSync(m));
          root.probeIdentity = identity(ids.lstatSync(p));
          root.phase = "owned";
          if (root.kind === "bootstrap")
            for (const child of record.roots.filter((r) => r.kind === "archive"))
              child.parent = { path: root.path, ...root.identity };
          write(record);
          fault("owned", record);
        }
        for (const root of record.roots) owned(record, root);
        fault("before-native", record);
        await settings.write(record.nativeTarget, expected);
        checkOwner(owner);
        fault("native", record);
        for (const root of record.roots) owned(record, root);
        return { id: token };
      });
    },
    async commit(owner, id, local) {
      return operation(async () => {
        checkOwner(owner);
        const record = await load();
        checkOwner(owner);
        if (!record || record.id !== id) throw pending();
        checkSelected(record);
        if (
          !sameSnapshot(snapshot(local), record.target) ||
          settings.read() !== record.nativeTarget
        )
          throw pending();
        for (const root of record.roots) owned(record, root);
        record.decision = "committed";
        fault("before-decision", record);
        write(record);
        fault("committed", record);
      });
    },
    async recover(owner, local, expectedId) {
      return operation(async () => {
        checkOwner(owner);
        const record = await load();
        checkOwner(owner);
        if (!record) return null;
        if (expectedId !== undefined && record.id !== expectedId) throw pending();
        checkLocal(record, local);
        checkSelected(record);
        for (const root of record.roots) owned(record, root);
        const current = settings.read(),
          target = record.decision === "committed" ? record.nativeTarget : record.nativePre;
        if (current !== record.nativePre && current !== record.nativeTarget)
          throw new Error("Newer native settings conflict with setup recovery; preserved");
        if (current !== target) await settings.write(target, current);
        checkOwner(owner);
        checkSelected(record);
        if (settings.read() !== target) throw pending();
        liveOwner = owner;
        return {
          id: record.id,
          decision: record.decision,
          local: record.decision === "committed" ? record.target : record.pre,
          native: target,
        };
      });
    },
    async finish(owner, id, local, localJournalRemoved) {
      return operation(async () => {
        checkOwner(owner);
        const record = await load();
        checkOwner(owner);
        if (!record || record.id !== id || localJournalRemoved !== true) throw pending();
        const expected = record.decision === "committed" ? record.target : record.pre;
        if (
          !sameSnapshot(snapshot(local), expected) ||
          settings.read() !==
            (record.decision === "committed" ? record.nativeTarget : record.nativePre)
        )
          throw pending();
        clean(record);
        fault("finished", record);
        fs.unlinkSync(journalPath());
        fault("journal-unlinked", record);
        liveOwner = undefined;
        plans.delete(id);
      });
    },
    async cancel(owner, token, local) {
      if (busy) throw pending();
      checkOwner(owner);
      if (exists()) {
        const record = await load();
        checkOwner(owner);
        if (record.id !== token || record.decision === "committed") throw pending();
        return this.recover(owner, snapshot(local), token);
      }
      const plan = plans.get(token),
        selection = selections.get(token);
      if ((plan && plan.owner !== owner) || (selection && selection.owner !== owner))
        throw expired();
      const revoked = new Set(plan ? plan.selectionTokens : [token]);
      for (const [key, other] of plans)
        if (key === token || other.selectionTokens.some((id) => revoked.has(id))) plans.delete(key);
      for (const id of revoked) selections.delete(id);
      return null;
    },
  };
}
module.exports = { createSetupStore, localStorageKind, directory };
