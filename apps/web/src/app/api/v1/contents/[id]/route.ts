// 稿件详情：当前版本全文、版本历史与选题来源。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().content.getContentDetail(actor, params.id),
});
