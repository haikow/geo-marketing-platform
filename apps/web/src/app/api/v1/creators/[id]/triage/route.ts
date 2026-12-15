// 达人审核台一秒分流（A 通过并认领保存破冰草稿 / D 不通过并记录拒因 / S 待定，带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) =>
    getCore().creators.triage(actor, uuidParam(params.id, "达人编号"), body),
});
