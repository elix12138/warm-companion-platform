import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";
export default defineConfig({ resolve: { alias: { "@warm/contracts": fileURLToPath(new URL("../contracts/src/index.ts", import.meta.url)) } } });
