import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PAGE_LOAD_FAILED, reportLovableError } from "./lovable-error-reporting";

const captureArgs = [
  "CTQA_PAGE_LOAD_FAILED",
  { schemaVersion: 1, source: "react_error_boundary", boundary: "tanstack_root_error_component" },
  { mechanism: "react_error_boundary", handled: false, severity: "error" },
];
const runtimeArgs = [{ message: "CTQA_PAGE_LOAD_FAILED" }];
const originalEvents = Object.getOwnPropertyDescriptor(window, "__lovableEvents");
const originalRuntime = Object.getOwnPropertyDescriptor(window, "__lovableReportRuntimeError");
const transports = { fetch: vi.fn(), xhr: vi.fn(), socket: vi.fn() };
function install(events: unknown, runtime: unknown) {
  Object.defineProperty(window, "__lovableEvents", {
    configurable: true,
    writable: true,
    value: events,
  });
  Object.defineProperty(window, "__lovableReportRuntimeError", {
    configurable: true,
    writable: true,
    value: runtime,
  });
}
beforeEach(() => {
  for (const transport of Object.values(transports))
    transport.mockReset().mockImplementation(() => {
      throw new Error("TRANSPORT_FORBIDDEN");
    });
  vi.stubGlobal("fetch", transports.fetch);
  vi.stubGlobal("XMLHttpRequest", transports.xhr);
  vi.stubGlobal("WebSocket", transports.socket);
  install(undefined, undefined);
});
afterEach(() => {
  // These numeric assertions never print private fixture values, even on failure.
  for (const transport of Object.values(transports)) expect(transport.mock.calls.length).toBe(0);
  vi.unstubAllGlobals();
  for (const [name, descriptor] of [
    ["__lovableEvents", originalEvents],
    ["__lovableReportRuntimeError", originalRuntime],
  ] as const) {
    if (descriptor) Object.defineProperty(window, name, descriptor);
    else Reflect.deleteProperty(window, name);
  }
  vi.restoreAllMocks();
});
function assertFixed(
  capture: ReturnType<typeof vi.fn>,
  runtime: ReturnType<typeof vi.fn>,
  count = 1,
) {
  expect(capture.mock.calls.length).toBe(count);
  expect(runtime.mock.calls.length).toBe(count);
  for (const [hook, expected] of [
    [capture, captureArgs],
    [runtime, runtimeArgs],
  ] as const)
    for (const args of hook.mock.calls) {
      // Equality is asserted as a boolean so an unsafe implementation cannot dump fixture data.
      expect(JSON.stringify(args) === JSON.stringify(expected)).toBe(true);
      expect(new TextEncoder().encode(JSON.stringify(args)).byteLength <= 512).toBe(true);
    }
}
it("supplies only bounded fixed literals through the two optional hooks", () => {
  const capture = vi.fn(),
    runtime = vi.fn();
  install({ captureException: capture }, runtime);
  const marker = "synthetic-private-pdf-account-path";
  const error = new Error(marker);
  error.stack = `${marker}/file.pdf?credential=fixture`;
  reportLovableError(error, {
    route: marker,
    filename: marker,
    url: marker,
    pdfText: marker,
    nested: { account: marker },
  });
  assertFixed(capture, runtime);
  expect(JSON.stringify([...capture.mock.calls, ...runtime.mock.calls]).includes(marker)).toBe(
    false,
  );
  expect(PAGE_LOAD_FAILED === "CTQA_PAGE_LOAD_FAILED").toBe(true);
});
it("ignores accessors and coercion/serialization methods on both error and context", () => {
  const capture = vi.fn(),
    runtime = vi.fn(),
    access = vi.fn(() => {
      throw new Error("FIXTURE_ACCESS_FORBIDDEN");
    });
  install({ captureException: capture }, runtime);
  const input = Object.create(null);
  for (const key of [
    "message",
    "stack",
    "path",
    "url",
    "filename",
    "toJSON",
    "toString",
    Symbol.toPrimitive,
  ])
    Object.defineProperty(input, key, { enumerable: true, get: access });
  reportLovableError(input, input, "enabled", input);
  expect(access.mock.calls.length).toBe(0);
  assertFixed(capture, runtime);
});
it("does not trigger Proxy traps or inspect revoked proxies", () => {
  const capture = vi.fn(),
    runtime = vi.fn(),
    access = vi.fn(() => {
      throw new Error("FIXTURE_ACCESS_FORBIDDEN");
    });
  install({ captureException: capture }, runtime);
  const proxy = new Proxy(
    {},
    {
      get: access,
      ownKeys: access,
      getOwnPropertyDescriptor: access,
      getPrototypeOf: access,
      has: access,
    },
  );
  reportLovableError(proxy, proxy, "enabled", proxy);
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  reportLovableError(revoked.proxy, revoked.proxy, "enabled", revoked.proxy);
  expect(access.mock.calls.length).toBe(0);
  assertFixed(capture, runtime, 2);
});
it("ignores cycles, oversized objects/strings and primitive thrown values or event codes", () => {
  const capture = vi.fn(),
    runtime = vi.fn();
  install({ captureException: capture }, runtime);
  const cycle: { self?: unknown } = {};
  cycle.self = cycle;
  const values: unknown[] = [
    cycle,
    { payload: "synthetic-private".repeat(8192) },
    "synthetic-private".repeat(8192),
    undefined,
    null,
    false,
    0,
    17n,
    Symbol("fixture"),
    () => {},
  ];
  for (const value of values) reportLovableError(value, value, "enabled", value);
  assertFixed(capture, runtime, values.length);
});
it("explicit disabled or unrecognized primitive policy does not even look up host hooks", () => {
  const lookup = vi.fn(() => {
    throw new Error("HOOK_LOOKUP_FORBIDDEN");
  });
  Object.defineProperty(window, "__lovableEvents", { configurable: true, get: lookup });
  Object.defineProperty(window, "__lovableReportRuntimeError", { configurable: true, get: lookup });
  reportLovableError(undefined, undefined, "disabled");
  reportLovableError(undefined, undefined, "unrecognized" as "enabled");
  expect(lookup.mock.calls.length).toBe(0);
});
it("absent hooks cause no replay when hooks later appear", () => {
  reportLovableError();
  const capture = vi.fn(),
    runtime = vi.fn();
  install({ captureException: capture }, runtime);
  assertFixed(capture, runtime, 0);
  reportLovableError();
  assertFixed(capture, runtime);
});
it.each(["capture", "runtime"] as const)("supports the individually present %s hook", (kind) => {
  const capture = vi.fn(),
    runtime = vi.fn();
  install(
    kind === "capture" ? { captureException: capture } : undefined,
    kind === "runtime" ? runtime : undefined,
  );
  reportLovableError();
  const calls = (kind === "capture" ? capture : runtime).mock.calls;
  expect(calls.length).toBe(1);
  expect(
    JSON.stringify(calls[0]) === JSON.stringify(kind === "capture" ? captureArgs : runtimeArgs),
  ).toBe(true);
  expect((kind === "capture" ? runtime : capture).mock.calls.length).toBe(0);
});
it.each(["capture", "runtime", "both"] as const)(
  "contains %s invocation failures independently without recursive reporting",
  (kind) => {
    const capture = vi.fn(() => {
      if (kind !== "runtime") throw new Error("HOOK_FAILED");
    });
    const runtime = vi.fn(() => {
      if (kind !== "capture") throw new Error("HOOK_FAILED");
    });
    install({ captureException: capture }, runtime);
    reportLovableError();
    assertFixed(capture, runtime);
  },
);
it.each(["events", "capture", "runtime"] as const)(
  "contains throwing %s hook lookup independently",
  (kind) => {
    const capture = vi.fn(),
      runtime = vi.fn(),
      lookup = vi.fn(() => {
        throw new Error("HOOK_FAILED");
      });
    install({ captureException: capture }, runtime);
    if (kind === "events")
      Object.defineProperty(window, "__lovableEvents", { configurable: true, get: lookup });
    if (kind === "capture")
      Object.defineProperty(window, "__lovableEvents", {
        configurable: true,
        value: Object.defineProperty({}, "captureException", { get: lookup }),
      });
    if (kind === "runtime")
      Object.defineProperty(window, "__lovableReportRuntimeError", {
        configurable: true,
        get: lookup,
      });
    reportLovableError();
    expect(lookup.mock.calls.length).toBe(1);
    expect(capture.mock.calls.length).toBe(kind === "runtime" ? 1 : 0);
    expect(runtime.mock.calls.length).toBe(kind === "runtime" ? 0 : 1);
  },
);
it("constructs fresh argument objects and preserves the capture hook receiver", () => {
  const capture = vi.fn(),
    runtime = vi.fn();
  const events = { captureException: capture };
  install(events, runtime);
  reportLovableError();
  reportLovableError();
  expect(capture.mock.contexts.length).toBe(2);
  expect(capture.mock.contexts.every((receiver) => receiver === events)).toBe(true);
  assertFixed(capture, runtime, 2);
  expect(capture.mock.calls[0]?.[1] === capture.mock.calls[1]?.[1]).toBe(false);
  expect(capture.mock.calls[0]?.[2] === capture.mock.calls[1]?.[2]).toBe(false);
  expect(runtime.mock.calls[0]?.[0] === runtime.mock.calls[1]?.[0]).toBe(false);
});
it.each([512, 513])("applies the complete argument byte cap at %i bytes", (bytes) => {
  const capture = vi.fn(),
    runtime = vi.fn();
  install({ captureException: capture }, runtime);
  vi.stubGlobal(
    "TextEncoder",
    class {
      encode() {
        return { byteLength: bytes };
      }
    },
  );
  reportLovableError();
  expect(capture.mock.calls.length).toBe(bytes <= 512 ? 1 : 0);
  expect(runtime.mock.calls.length).toBe(bytes <= 512 ? 1 : 0);
});
it("is inert without a browser window", () => {
  const capture = vi.fn(),
    runtime = vi.fn();
  install({ captureException: capture }, runtime);
  vi.stubGlobal("window", undefined);
  reportLovableError();
  expect(capture.mock.calls.length + runtime.mock.calls.length).toBe(0);
});
