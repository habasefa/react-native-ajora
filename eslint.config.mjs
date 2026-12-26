import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "@typescript-eslint/eslint-plugin";

export default [
  { ignores: ["**/lib/", "**/dist/", "**/node_modules/", "example-app/.expo/", "coverage/"] },
  js.configs.recommended,
  ...tseslint.configs["flat/recommended"],
  {
    files: ["**/*.{ts,tsx,mts}"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  {
    files: ["packages/react-native/**/*.{ts,tsx}", "example-app/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": [
        "error",
        { additionalHooks: "(useAnimatedStyle|useAnimatedProps|useDerivedValue|useAnimatedReaction)" },
      ],
      // Protocol payloads and slot props are open types.
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-namespace": "off",
      "@typescript-eslint/ban-ts-comment": "off",
      // Optional native modules are loaded in try/catch.
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    files: ["packages/react-native/src/**/*.{ts,tsx}"],
    ignores: ["packages/react-native/src/ag-ui/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["@ag-ui/*"], message: "Import it from src/ag-ui." }] },
      ],
    },
  },
  {
    files: ["**/scripts/**", "*.{js,cjs,mjs}"],
    languageOptions: { globals: { console: "readonly", process: "readonly", module: "writable" } },
  },
];
