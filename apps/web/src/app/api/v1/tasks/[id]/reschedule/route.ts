// 改期 / 切换发布方式：用新计划和新任务替代还没开始的旧任务（幂等，requestId 在请求体里）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) => getCore().publishing.reschedule(actor, params.id, body),
});
