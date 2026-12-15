// 一键采用当前版本上的 Hydrogen 润色文案与分镜，新建“待确认”版本。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.adoptContentAdvice(actor, body),
});
