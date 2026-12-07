// App 推广的接入配置（App、活动、落地页、双店地址）：登录后可读；保存要求管理范围。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async () => getCore().promotion.getConfig(),
});

export const PUT = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.setConfig(actor, body),
});
