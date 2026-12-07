// 发布任务详情：状态、回执与状态流水。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().publishing.getTask(actor, params.id),
});
