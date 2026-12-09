// 从 Shlink 拉取访问事件并幂等入库，同步渠道来源。管理员或 publish:confirm 权限可触发。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.syncShlinkVisits(actor, body),
});
