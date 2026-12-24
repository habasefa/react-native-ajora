import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "@typescript-eslint/eslint-plugin";

export default [
  { ignores: ["lib/", "example-app/node_modules/", "example-app/.expo/", "coverage/"] },
  js.configs.recommended,
  ...tseslint.configs["flat/recommended"],
  {
    files: ["packages/**/*.{ts,tsx}", "example-app/**/*.{ts,tsx}"],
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
    files: ["scripts/**", "*.{js,cjs}"],
    languageOptions: { globals: { console: "readonly", process: "readonly", module: "writable" } },
  },
];
