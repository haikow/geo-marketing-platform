// 重试失败的生成任务：沿用原输入，不重复扣配额。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().generation.retryJob(actor, params.id),
});
