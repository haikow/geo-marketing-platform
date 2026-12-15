// 用 Hydrogen 多模态拆解爆款视频与文案并给出我方改编建议（按 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.requestViralBreakdown(actor, body),
});
