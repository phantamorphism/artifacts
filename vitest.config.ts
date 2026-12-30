import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/*.test.ts"] }, // test/dom runs in Node, see package.json
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" }, miniflare: { bindings: { ARTIFACTS_SECRET: "only-for-tests-only-for-tests-only-for-tests" } } })],
});
