// 登记一条建联记录（带 requestId）：邀约、回复、跟进、拒绝或备注。系统只记录，不替员工发送。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) => getCore().creators.logEvent(actor, params.id, body),
});
