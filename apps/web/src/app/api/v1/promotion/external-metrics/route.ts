// 外部只读指标登记/同步（Meta Ads 币种花费、社媒原生指标、App 内业务成功事件）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.saveExternalMetric(actor, body),
});
