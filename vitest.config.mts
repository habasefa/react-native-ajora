import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Tests use the sources, so they need no build.
const alias = [
  {
    find: /^@ajora\/server\/(runner)$/,
    replacement: from("./packages/server/src/$1.ts"),
  },
  {
    find: /^@ajora\/server\/mastra$/,
    replacement: from("./packages/server/src/mastra/index.ts"),
  },
  {
    find: /^@ajora\/(server|postgres)$/,
    replacement: from("./packages/$1/src/index.ts"),
  },
];

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "html"],
      include: ["packages/*/src/**/*.{ts,tsx}"],
      exclude: ["**/*.d.ts", "**/index.ts", "**/*.spec.ts", "**/__tests__/**"],
    },
    projects: [
      "./packages/react-native/vitest.config.ts",
      {
        resolve: { alias },
        test: {
          name: "server",
          include: [
            "packages/{server,postgres}/src/**/*.spec.ts",
            "tests/**/*.spec.ts",
          ],
        },
      },
      {
        resolve: {
          alias: [
            ...alias,
            { find: /^@mastra\/core/, replacement: "mastra-core-latest" },
          ],
        },
        test: { name: "latest Mastra", include: ["tests/mastra.spec.ts"] },
      },
    ],
  },
});
