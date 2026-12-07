// 运营总览：按上海自然日（day=YYYY-MM-DD，不填是今天）看当前活动的过程指标和官方结果。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().promotion.getOverview(actor, queryInput(new URL(request.url).searchParams)),
});
