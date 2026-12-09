// 推广平台字典：列出（人人可读）、新增（管理员）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async () => getCore().promotion.listPlatforms(),
});

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.createPlatform(actor, body),
});
