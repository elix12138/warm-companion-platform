import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";
export default defineConfig({ resolve: { alias: {
  "@warm/contracts": fileURLToPath(new URL("../../packages/contracts/src/index.ts", import.meta.url)),
  "@warm/agent-core": fileURLToPath(new URL("../../packages/agent-core/src/index.ts", import.meta.url)),
  "@warm/database": fileURLToPath(new URL("../../packages/database/src/index.ts", import.meta.url))
} }, test: {
  env: { NODE_ENV: "test", ALLOW_TEST_USER_HEADERS: "true", ALLOW_LOCAL_DEMO_USER: "false" },
  testTimeout: 20000, fileParallelism: false
} });
