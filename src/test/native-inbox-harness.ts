import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import type { FailedImport } from "@/lib/qa-import-failure";
const require = createRequire(import.meta.url),
  fs: typeof import("node:fs") = require("node:fs"),
  path: typeof import("node:path") = require("node:path");
export function nativeInboxHarness(
  root: string,
  hasSavedCopy: (digest: string) => boolean = () => false,
) {
  const handlers = new Map<string, unknown>(),
    main = fs.readFileSync("electron/main.cjs", "utf8");
  const code = main.slice(
    main.indexOf("const inbox ="),
    main.indexOf('handleAppMessage("ctqa:openLibrary"'),
  );
  const guard = (dir: string) => {
    const relative = path.relative(fs.realpathSync(root), fs.realpathSync(dir));
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
      throw Error("Inbox containment failure");
  };
  const helper = path.resolve("electron/inbox.cjs");
  const dependencies = {
    fs,
    path,
    createHash,
    randomUUID,
    libraryRoot: () => root,
    checkArchiveDirectory: guard,
    catalog: { hasSavedCopy },
    bindingConfig: async () => {},
    handleAppMessage: (name: string, handler: unknown) => handlers.set(name, handler),
    createInboxStore: fs.existsSync(helper) ? require(helper).createInboxStore : undefined,
  };
  new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
  return {
    list: async () =>
      await (
        handlers.get("ctqa:listFailedImports") as () => FailedImport[] | Promise<FailedImport[]>
      )(),
    settled: async (ids: unknown) =>
      await (
        handlers.get("ctqa:settledFailedImports") as (
          ...args: unknown[]
        ) => string[] | Promise<string[]>
      )({}, ids),
    save: (name: string, code: string, data: Uint8Array) =>
      Promise.resolve(
        (
          handlers.get("ctqa:saveFailedImport") as (
            ...args: unknown[]
          ) => FailedImport | null | Promise<FailedImport | null>
        )({}, name, code, data, {}),
      ),
    ack: async (id: string, token?: string) =>
      await (
        handlers.get("ctqa:reviewFailedImport") as (...args: unknown[]) => void | Promise<void>
      )({}, id, token),
    open: async (id: string) =>
      await (
        handlers.get("ctqa:openFailedImport") as (
          ...args: unknown[]
        ) => Uint8Array | Promise<Uint8Array>
      )({}, id),
  };
}
