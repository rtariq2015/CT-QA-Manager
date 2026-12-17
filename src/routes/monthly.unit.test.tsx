import type { ComponentType, ReactNode } from "react";
import type { UnitConfig } from "@/lib/qa-settings";
type MockRoute = { component: ComponentType };
import { render, cleanup } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { newUnit } from "@/lib/qa-identity";
import { DEFAULT, normalizeConfig } from "@/lib/qa-settings";
const state = vi.hoisted(() => ({
  search: {} as { unit?: string | undefined },
  config: null as UnitConfig | null,
}));
vi.mock("@/lib/qa-store", () => ({
  useQa: () => ({
    reports: [],
    today: "2026-12-15",
    schedule: { days: "every", dueDay: 10 },
    config: state.config,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: MockRoute) => ({
    ...options,
    useSearch: () => state.search,
    useNavigate: () => vi.fn(),
  }),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
import { Route } from "./monthly";
afterEach(cleanup);
it.each(["first", "second", undefined, "legacy", "unit-invalid"])(
  "prints only a selected physical unit and rejects absent/invalid selection %s",
  (pick) => {
    const a = newUnit("Renamed X.cite", "xcite"),
      b = newUnit("Renamed X.cite", "xcite");
    a.serial = "000-A";
    b.serial = "000-B";
    state.config = normalizeConfig({
      ...DEFAULT,
      schemaVersion: 2,
      units: [a, b],
      sources: [],
      assignments: {},
    });
    state.search = {
      unit: pick === "first" ? a.id : pick === "second" ? b.id : pick,
    };
    const Component = (Route as unknown as MockRoute).component;
    const { container, getByRole } = render(<Component />);
    const print = container.querySelector("section")!;
    if (pick === "first" || pick === "second") {
      const chosen = pick === "first" ? a : b,
        other = pick === "first" ? b : a;
      expect(print.textContent).toContain(chosen.id);
      expect(print.textContent).toContain(chosen.serial);
      expect(print.textContent).not.toContain(other.id);
      expect(print.textContent).not.toContain("Flash");
      expect(print.querySelectorAll("h2")).toHaveLength(1);
    } else {
      expect(print.textContent).not.toContain("Daily reports received");
      expect(getByRole("button", { name: "Print monthly summary" })).toBeDisabled();
    }
  },
);
