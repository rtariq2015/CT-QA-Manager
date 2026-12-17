import { useEffect, useState, type RefObject } from "react";
import { localDate } from "./qa-data";
import { DEFAULT, normalizeConfig, SETTINGS_KEY, type UnitConfig } from "./qa-settings";
import { settingsBaseToken } from "./qa-setup";
import type { Schedule } from "./qa-store-types";

/** Dark mode and compact spacing, remembered on this computer. */
export function useAppearance() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const t = localStorage.getItem("qa-theme");
    if (t === "dark" || t === "light") setTheme(t);
    else if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) setTheme("dark");
    setCompact(localStorage.getItem("qa-compact") === "1");
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("compact", compact);
  }, [theme, compact]);
  const toggleTheme = () =>
    setTheme((t) => {
      const n = t === "dark" ? "light" : "dark";
      localStorage.setItem("qa-theme", n);
      return n;
    });
  const toggleCompact = () =>
    setCompact((c) => {
      localStorage.setItem("qa-compact", c ? "0" : "1");
      return !c;
    });
  return { theme, toggleTheme, compact, toggleCompact };
}

/** Today's date and the saved schedule. Settings changed by another window ask for a reload. */
export function useCalendar(
  configRef: RefObject<UnitConfig>,
  configInstalled: RefObject<boolean>,
  requireReload: () => void,
) {
  const [clockDay, setClockDay] = useState("");
  const [schedule, setSchedule] = useState<Schedule>(DEFAULT);
  useEffect(() => {
    const updateDay = () => setClockDay(localDate());
    const updateSchedule = () => {
      try {
        const { days, dueDay } = normalizeConfig(
          JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null"),
        );
        setSchedule({ days, dueDay });
      } catch {
        setSchedule(DEFAULT);
      }
    };
    const checkExternalSettings = () => {
      updateSchedule();
      if (!configInstalled.current) return;
      try {
        const text = localStorage.getItem(SETTINGS_KEY);
        if (!text || settingsBaseToken(JSON.parse(text)) !== settingsBaseToken(configRef.current))
          requireReload();
      } catch {
        requireReload();
      }
    };
    const storage = (event: StorageEvent) => {
      if (event.key === SETTINGS_KEY || event.key === null) checkExternalSettings();
    };
    updateDay();
    updateSchedule();
    const clock = window.setInterval(updateDay, 30_000);
    window.addEventListener("focus", updateDay);
    window.addEventListener("ctqa:settings", checkExternalSettings);
    window.addEventListener("storage", storage);
    return () => {
      window.clearInterval(clock);
      window.removeEventListener("focus", updateDay);
      window.removeEventListener("ctqa:settings", checkExternalSettings);
      window.removeEventListener("storage", storage);
    };
  }, [requireReload, configRef, configInstalled]);
  return { today: clockDay, schedule };
}
