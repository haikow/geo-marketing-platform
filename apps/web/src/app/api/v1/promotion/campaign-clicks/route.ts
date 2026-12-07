// 运营总览的“查看平台跳转记录”：当前活动下全部入口的记录，新的在前。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => getCore().promotion.listCampaignClicks(actor),
});
