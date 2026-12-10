// V4.11.6 多目标批量确认或提交人工审批：同一稿件版本一次锁定多个平台与版位目标，逐目标独立审批与登记回执。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().publishing.confirmBatch(actor, body),
});
