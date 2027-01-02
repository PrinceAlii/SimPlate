// @ts-check
// Flat config for the TypeScript workspaces (apps/web, packages/, services/, tools/).
// Type-aware rules read the tsconfig.json nearest to each file.
import { fileURLToPath } from "node:url";
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/.wrangler/**", "contracts/fixtures/generated/**"],
  },
  {
    files: ["apps/web/**/*.{ts,tsx}", "packages/**/*.ts", "services/**/*.ts", "tools/**/*.ts"],
    extends: [eslint.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: fileURLToPath(new URL(".", import.meta.url)),
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
  },
);
