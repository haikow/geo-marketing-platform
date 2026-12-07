// 更正成功任务的回执：只改链接或时间，或者撤销误记的成功并转回待对账。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) => getCore().publishing.correctReceipt(actor, params.id, body),
});
