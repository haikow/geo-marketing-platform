// Shlink 短链服务配置：读取与保存。页面配置优先于环境变量；只有管理范围能读写。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => getCore().settings.getShlink(actor),
});

export const PUT = apiRoute({
  handler: async ({ actor, body }) => getCore().settings.updateShlink(body, actor),
});
