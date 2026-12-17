import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(`electron/${file}`, "utf8");
const channels = (text: string, pattern: RegExp) =>
  [...new Set([...text.matchAll(pattern)].map((match) => match[1]!))].sort();

describe("calls between the app window and the desktop program", () => {
  const offered = channels(
    read("preload.cjs"),
    /(?:ipcRenderer\.invoke|captureInvoke|qaSync)\(\s*"(ctqa:\w+)"/g,
  );
  const handled = channels(
    read("main.cjs"),
    /(?:(?:handleAppMessage|handleCapture)\(|\[)\s*"(ctqa:\w+)"(?:, (?:"read"|"compare")\]|, (?!"))/g,
  );

  it("offers the window every call the program handles, and no others", () => {
    expect(offered.length).toBeGreaterThan(20);
    expect(offered).toEqual(handled);
  });

  it("offers every call the window's code expects", () => {
    const bridge = readFileSync("src/lib/qa-desktop.ts", "utf8")
      .split("export interface DesktopBridge")[1]!
      .split("\n}")[0]!;
    const expected = channels(bridge, /^ {2}(\w+)\??\(/gm);
    expect(expected).toContain("saveFailedImport");
    for (const name of expected)
      expect(read("preload.cjs")).toMatch(new RegExp(`^ +${name}: `, "m"));
  });
});
