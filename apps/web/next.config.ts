import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 内部后台每个请求都要读会话和数据库，不做静态壳，关闭 Cache Components。
  cacheComponents: false,
  output: "standalone",
  // 单体仓库：文件追踪以仓库根为基准，才能带上 packages/* 的源码。
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // 内部后台不允许被别的网页嵌套，避免有人被诱导在看不见的页面里点“确认发布”。
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
