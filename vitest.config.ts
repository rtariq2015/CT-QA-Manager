import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // Default remains the experimental full suite; shipping folder-copy scope
    // physically disables capture APIs and defers these optional feature suites.
    exclude: [
      ...configDefaults.exclude,
      ...(process.env["CTQA_RELEASE_SCOPE"] === "folder-copy"
        ? [
            "src/lib/qa-native-portable-capture.test.ts",
            "src/lib/qa-portable-capture.test.tsx",
            "src/lib/qa-portable-snapshot.test.ts",
            "src/lib/qa-portable-zip.test.ts",
            "src/lib/qa-portable-restore.test.ts",
          ]
        : []),
    ],
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
