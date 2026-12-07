// 人工办理发布任务：开始办理、登记回执、对账、取消、恢复、检查是否到期。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) => getCore().publishing.operateTask(actor, params.id, body),
});
