import { adaptDesktopBridge, type DesktopBridge, type RawDesktopBridge } from "@/lib/qa-desktop";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import * as schemaModule from "../../electron/unit-schema.mjs";
const nativeRequire = createRequire(import.meta.url);
const { createWriteBarrier } = nativeRequire("../../electron/write-barrier.cjs");
type Reservation = { run<T>(action: () => Promise<T>): Promise<T>; release(): void };
interface Barrier {
  run<T>(action: () => Promise<T>): Promise<T>;
  reserve(): Promise<Reservation>;
  readonly pending: number;
  readonly generation: number;
}
/** Executes actual main registration/handlers, never Electron runtime or a real picker. */
export function nativeCaptureHarness(folders?: { realpath(folder: string): Promise<string> }) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "ctqa-admission-"));
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  let barrier!: Barrier;
  const forbidden = () => {
    throw new Error("Synthetic boundary forbids platform/network/UI execution");
  };
  const app = {
    isPackaged: false,
    getPath: () => profile,
    whenReady: () => new Promise(() => {}),
    on: () => {},
    quit: forbidden,
  };
  const fakeElectron = {
    app,
    BrowserWindow: forbidden,
    ipcMain: {
      handle: (name: string, action: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(name, action),
    },
    protocol: { registerSchemesAsPrivileged: () => {}, handle: forbidden },
    dialog: { showOpenDialog: forbidden, showErrorBox: forbidden },
    shell: { openPath: forbidden },
    safeStorage: { isEncryptionAvailable: forbidden },
  };
  const mainPath = path.resolve("electron/main.cjs");
  const requireMain = createRequire(mainPath);
  const require = (name: string) => {
    if (name === "electron") return fakeElectron;
    if (name === "child_process") return { execFile: forbidden };
    if (name === "./real-folder.cjs" && folders) {
      const { createRealFolder } = requireMain(name);
      return { createRealFolder: () => createRealFolder(folders) };
    }
    if (name === "./write-barrier.cjs")
      return {
        createWriteBarrier: (options: unknown) => {
          barrier = createWriteBarrier(options);
          return barrier;
        },
      };
    if (["./network-logins.cjs", "./offsite-backup.cjs"].includes(name))
      return {
        createNetworkLogins: forbidden,
        backupDestination: forbidden,
        writeOffsiteBackup: forbidden,
      };
    return requireMain(name);
  };
  const code = fs
    .readFileSync(mainPath, "utf8")
    .replaceAll('import("./unit-schema.mjs")', "Promise.resolve(schemaModule)");
  const internals = new Function(
    "require",
    "__dirname",
    "process",
    "schemaModule",
    code +
      "\nreturn {invalidate: owner => invalidateRequester(owner), catalog, inboxStore, settingsStore, folderPicker, libraryRoot, settingsPath, shutdownCapture: () => nativeCapture.shutdown()};",
  )(
    require,
    path.dirname(mainPath),
    { platform: process.platform, execPath: path.join(root, "synthetic-node") },
    schemaModule,
  ) as {
    invalidate(owner: object): void;
    catalog: {
      save(input: object): void;
      reports(url: string): unknown[];
      strictInventory(artifacts: unknown[]): unknown;
    };
    inboxStore: {
      save(
        name: string,
        code: string,
        bytes: Uint8Array,
        binding?: object,
      ): { id: string; inboxToken: string } | null;
      review(id: string, token?: string): void;
      list(): unknown[];
      strictInventory(artifacts: unknown[], read: unknown): unknown;
    };
    settingsStore: { read(): string | null };
    folderPicker: { assertAvailable(): void };
    libraryRoot(): string;
    settingsPath(): string;
    shutdownCapture(): Promise<void>;
  };
  const frame = { url: "ctqa://app/" };
  const sender = { mainFrame: frame };
  const event = () => ({ sender, senderFrame: frame });
  const captureActivity = { readStarted: 0, readSettled: 0, cancelStarted: 0, cancelSettled: 0 };
  const invoke = (name: string, ...args: unknown[]) => {
    const handler = handlers.get(name);
    if (!handler) return Promise.reject(new Error("Unknown synthetic IPC"));
    const operation =
      name === "ctqa:readCaptureMember"
        ? "read"
        : name === "ctqa:cancelCapture"
          ? "cancel"
          : undefined;
    if (operation) captureActivity[`${operation}Started`]++;
    try {
      return Promise.resolve(handler(event(), ...args)).finally(() => {
        if (operation) captureActivity[`${operation}Settled`]++;
      });
    } catch (error) {
      if (operation) captureActivity[`${operation}Settled`]++;
      return Promise.reject(error);
    }
  };
  // Bounded test model of documented contextBridge copying, not Electron runtime proof.
  function copied<T>(value: T): T {
    const result = structuredClone(value);
    function freeze(v: unknown) {
      if (!v || typeof v !== "object" || ArrayBuffer.isView(v)) return;
      for (const child of Object.values(v)) freeze(child);
      Object.freeze(v);
    }
    freeze(result);
    return result;
  }
  function makeRawBridge(
    transport: (name: string, ...args: unknown[]) => Promise<unknown> = invoke,
  ): RawDesktopBridge {
    let exposed: RawDesktopBridge | undefined;
    const preload = fs.readFileSync("electron/preload.cjs", "utf8");
    new Function("require", preload)((name: string) => {
      if (name !== "electron") throw new Error("Unexpected preload dependency");
      return {
        contextBridge: {
          exposeInMainWorld: (_name: string, api: RawDesktopBridge) => {
            // Preserve the exact keys of the actual preload API. Only functions cross this
            // synthetic bridge; each callable has its own original argument/return contract.
            exposed = Object.freeze(
              Object.fromEntries(
                Object.entries(api).map(([key, method]) => {
                  if (typeof method !== "function") throw Error("Unexpected preload data field");
                  const callable = method as (...args: unknown[]) => Promise<unknown>;
                  return [
                    key,
                    async (...args: unknown[]) => {
                      try {
                        return copied(await callable.apply(api, copied(args)));
                      } catch (error) {
                        // Errors are copied without application-defined custom properties.
                        throw new Error(error instanceof Error ? error.message : "COPIED_ERROR");
                      }
                    },
                  ];
                }),
              ),
            ) as unknown as RawDesktopBridge;
          },
        },
        ipcRenderer: { invoke: transport },
      };
    });
    if (!exposed) throw Error("Preload did not expose bridge");
    return exposed;
  }
  function makeBridge(
    transport?: (name: string, ...args: unknown[]) => Promise<unknown>,
  ): DesktopBridge {
    return adaptDesktopBridge(makeRawBridge(transport));
  }
  const rawBridge = makeRawBridge();

  return {
    root,
    profile,
    dialog: fakeElectron.dialog,
    barrier,
    native: internals,
    captureActivity,
    makeBridge,
    makeRawBridge,
    rawBridge,
    bridge: adaptDesktopBridge(rawBridge),
    frame,
    sender,
    call(name: string, ...args: unknown[]) {
      return invoke(name, ...args);
    },
    revoke() {
      internals.invalidate(sender);
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
