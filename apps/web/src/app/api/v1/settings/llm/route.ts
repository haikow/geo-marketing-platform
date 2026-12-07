// “模型接入”的配置：读取与保存。页面配置优先于环境变量；只有管理范围能读写。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => getCore().settings.getLlm(actor),
});

export const PUT = apiRoute({
  handler: async ({ actor, body }) => getCore().settings.updateLlm(body, actor),
});
