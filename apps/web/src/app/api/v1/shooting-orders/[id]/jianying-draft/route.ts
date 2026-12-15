// 导出该拍摄单的标准剪映 / CapCut 桌面版草稿 JSON 包。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) =>
    getCore().shooting.exportJianYingDraft(actor, uuidParam(params.id, "拍摄单编号")),
});
