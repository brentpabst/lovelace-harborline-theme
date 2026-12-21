// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["assets/fonts/fonts.js"]),
  {
    files: ["eslint.config.mjs", "{src,tests}/**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended]
  }
);
