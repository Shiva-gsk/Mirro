import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@mirro/board-schema": path.join(root, "packages/board-schema/src/index.ts"),
      "@mirro/contracts": path.join(root, "packages/contracts/src/index.ts"),
      "@mirro/crdt-client": path.join(root, "packages/crdt-client/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: [
      "apps/web/test/**/*.test.ts",
      "packages/*/test/**/*.test.ts",
      "services/backend/test/**/*.test.ts",
    ],
  },
});
