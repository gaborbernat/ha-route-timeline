import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import sort from "eslint-plugin-simple-import-sort";
import unused from "eslint-plugin-unused-imports";
import ts from "typescript-eslint";

export default defineConfig(
  { ignores: ["coverage/**", "dist/**", "test-results/**", "playwright-report/**"] },
  js.configs.recommended,
  {
    plugins: { "simple-import-sort": sort, "unused-imports": unused },
    rules: {
      "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }],
      "simple-import-sort/imports": "error",
      "simple-import-sort/exports": "error",
      "unused-imports/no-unused-imports": "error",
    },
  },
  {
    files: ["**/*.ts"],
    extends: [ts.configs.strictTypeChecked, ts.configs.stylisticTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/consistent-type-exports": "error",
    },
  },
);
