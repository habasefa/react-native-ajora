import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // For the tests of both sides together, without a build.
    alias: {
      "@ajora/server": fileURLToPath(
        new URL("../server/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    globals: true,
    include: [
      "src/**/__tests__/**/*.{test,spec}.{ts,tsx}",
      "src/**/*.{test,spec}.{ts,tsx}",
    ],
    name: "react-native",
    exclude: ["node_modules", "lib"],
  },
});
