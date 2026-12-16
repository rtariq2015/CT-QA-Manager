import "@testing-library/jest-dom/vitest";

// Model the supported secure-browser Web Locks contract for jsdom provider tests.
// Actual platform availability/refusal is tested separately; no runtime claim.
let settingsLocks: Promise<unknown> = Promise.resolve();
Object.defineProperty(navigator, "locks", {
  configurable: true,
  value: {
    request: (_name: string, options: { signal?: AbortSignal }, action: () => Promise<unknown>) => {
      const result = settingsLocks.then(() => {
        if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        return action();
      });
      settingsLocks = result.catch(() => {});
      return result;
    },
  },
});

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});
