import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.ts"],
    // 所有测试文件共用同一个测试库，且每个用例前会清空全部表，因此文件之间必须串行。
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
