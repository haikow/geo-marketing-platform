import { defineConfig } from "vitest/config";

// 网页这边只测不依赖数据库的入口逻辑（例如 MCP 工具）；需要数据库的业务规则在 packages/core 的测试里。
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
