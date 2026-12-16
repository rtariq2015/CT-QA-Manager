import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import type { ErrorComponentProps } from "@tanstack/react-router";
const adapter = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()) }));
vi.mock("@tanstack/react-router", () => ({
  createRootRouteWithContext: () => (options: unknown) => options,
  useRouter: () => adapter,
  HeadContent: () => null,
  Scripts: () => null,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
import { Route } from "./__root";
import { PAGE_LOAD_FAILED } from "@/lib/lovable-error-reporting";
const Boundary = (Route as unknown as { errorComponent: ComponentType<ErrorComponentProps> })
  .errorComponent;
const oldEvents = Object.getOwnPropertyDescriptor(window, "__lovableEvents");
const oldRuntime = Object.getOwnPropertyDescriptor(window, "__lovableReportRuntimeError");
const capture = vi.fn(),
  runtime = vi.fn(),
  consoleError = vi.fn(),
  fetchTransport = vi.fn();
function install(events: unknown, report: unknown) {
  Object.defineProperty(window, "__lovableEvents", {
    configurable: true,
    writable: true,
    value: events,
  });
  Object.defineProperty(window, "__lovableReportRuntimeError", {
    configurable: true,
    writable: true,
    value: report,
  });
}
beforeEach(() => {
  capture.mockReset();
  runtime.mockReset();
  consoleError.mockReset();
  adapter.invalidate.mockClear();
  fetchTransport.mockReset().mockImplementation(() => {
    throw new Error("TRANSPORT_FORBIDDEN");
  });
  vi.stubGlobal("fetch", fetchTransport);
  vi.spyOn(console, "error").mockImplementation(consoleError);
  install({ captureException: capture }, runtime);
});
afterEach(() => {
  cleanup();
  expect(fetchTransport.mock.calls.length).toBe(0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const [key, descriptor] of [
    ["__lovableEvents", oldEvents],
    ["__lovableReportRuntimeError", oldRuntime],
  ] as const) {
    if (descriptor) Object.defineProperty(window, key, descriptor);
    else Reflect.deleteProperty(window, key);
  }
});
function assertFixed() {
  expect(consoleError.mock.calls.length > 0).toBe(true);
  expect(
    consoleError.mock.calls.every(
      (args) => args.length === 1 && args[0] === "CTQA_PAGE_LOAD_FAILED",
    ),
  ).toBe(true);
  expect(capture.mock.calls.length).toBe(1);
  expect(runtime.mock.calls.length).toBe(1);
  // Boolean checks avoid exposing a fixture's private values if a regression occurs.
  expect(
    JSON.stringify(capture.mock.calls[0]) ===
      JSON.stringify([
        "CTQA_PAGE_LOAD_FAILED",
        {
          schemaVersion: 1,
          source: "react_error_boundary",
          boundary: "tanstack_root_error_component",
        },
        { mechanism: "react_error_boundary", handled: false, severity: "error" },
      ]),
  ).toBe(true);
  expect(
    JSON.stringify(runtime.mock.calls[0]) ===
      JSON.stringify([{ message: "CTQA_PAGE_LOAD_FAILED" }]),
  ).toBe(true);
  for (const call of [...capture.mock.calls, ...runtime.mock.calls])
    expect(new TextEncoder().encode(JSON.stringify(call)).byteLength <= 512).toBe(true);
}
it("actual configured error screen uses a fixed console/support code and keeps retry and home controls", () => {
  const marker = "synthetic-private-report-query-account";
  const error = Object.assign(new Error(marker), {
    stack: `${marker}/file.pdf?fixture=private`,
    filename: marker,
    pdfText: marker,
  });
  const reset = vi.fn();
  const rendered = render(<Boundary error={error} reset={reset} />);
  expect(screen.getByRole("heading", { name: "This page didn't load" })).toBeInTheDocument();
  expect((rendered.container.textContent ?? "").includes(marker)).toBe(false);
  expect(screen.getByText(/include support code/).textContent?.includes(PAGE_LOAD_FAILED)).toBe(
    true,
  );
  expect(screen.getByRole("link", { name: "Go home" }).getAttribute("href")).toBe("/");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(adapter.invalidate.mock.calls.length).toBe(1);
  expect(reset.mock.calls.length).toBe(1);
  assertFixed();
});
it.each(["getters", "proxy", "revoked", "cycle"] as const)(
  "does not inspect an opaque %s error prop",
  (kind) => {
    const access = vi.fn(() => {
      throw new Error("FIXTURE_ACCESS_FORBIDDEN");
    });
    let input: unknown;
    if (kind === "getters") {
      input = Object.create(null);
      for (const key of ["message", "stack", "filename", "toJSON", "toString", Symbol.toPrimitive])
        Object.defineProperty(input, key, { enumerable: true, get: access });
    } else if (kind === "proxy")
      input = new Proxy(
        {},
        { get: access, ownKeys: access, getPrototypeOf: access, getOwnPropertyDescriptor: access },
      );
    else if (kind === "revoked") {
      const value = Proxy.revocable({}, {});
      value.revoke();
      input = value.proxy;
    } else {
      const value: { self?: unknown } = {};
      value.self = value;
      input = value;
    }
    render(<Boundary error={input as Error} reset={vi.fn()} />);
    expect(access.mock.calls.length).toBe(0);
    assertFixed();
  },
);
it.each(["capture", "runtime", "both"] as const)(
  "keeps recovery functional when %s optional hooks throw",
  (kind) => {
    if (kind !== "runtime")
      capture.mockImplementation(() => {
        throw new Error("HOOK_FAILED");
      });
    if (kind !== "capture")
      runtime.mockImplementation(() => {
        throw new Error("HOOK_FAILED");
      });
    const reset = vi.fn();
    render(<Boundary error={new Error("synthetic-private")} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset.mock.calls.length).toBe(1);
    expect(adapter.invalidate.mock.calls.length).toBe(1);
    expect(screen.getByRole("link", { name: "Go home" }).getAttribute("href")).toBe("/");
    assertFixed();
  },
);
it("does not replay an absent-hook report when the root error prop later changes", () => {
  install(undefined, undefined);
  const reset = vi.fn();
  const rendered = render(<Boundary error={new Error("synthetic-private")} reset={reset} />);
  install({ captureException: capture }, runtime);
  rendered.rerender(<Boundary error={new Error("synthetic-private-replacement")} reset={reset} />);
  expect(capture.mock.calls.length + runtime.mock.calls.length).toBe(0);
  expect(
    consoleError.mock.calls.every((args) => args.length === 1 && args[0] === PAGE_LOAD_FAILED),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reset.mock.calls.length).toBe(1);
});
