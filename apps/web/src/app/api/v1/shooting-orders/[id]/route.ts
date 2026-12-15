// 单张剪同款拍摄单的详情读取与元信息（标题、道具清单、配乐说明）修改。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) =>
    getCore().shooting.getOrder(actor, uuidParam(params.id, "拍摄单编号")),
});

export const PATCH = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) =>
    getCore().shooting.updateOrder(actor, uuidParam(params.id, "拍摄单编号"), body),
});
