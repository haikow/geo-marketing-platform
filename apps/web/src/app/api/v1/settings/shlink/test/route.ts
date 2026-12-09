// 用页面上填的值真的连接一次 Shlink，验证连得上且 API Key 有效。不改动已保存的配置。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().settings.testShlink(body, actor),
});
