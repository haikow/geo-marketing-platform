// 生成任务的进度与结果：选题任务返回候选，成稿任务返回建立的稿件。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().generation.getJob(actor, params.id),
});
