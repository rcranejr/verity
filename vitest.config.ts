import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@verity/core": r("./packages/core/src/index.ts"),
      "@verity/db": r("./packages/db/src/index.ts"),
      "@verity/ai": r("./packages/ai/src/index.ts"),
      "@verity/crm": r("./packages/crm/src/index.ts"),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    fileParallelism: false,
    globalSetup: ["./packages/db/test/global-setup.ts"],
  },
});
