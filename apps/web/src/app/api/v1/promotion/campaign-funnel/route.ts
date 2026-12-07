// 共用主页汇总：从一条 App 推广任务看同一个活动的共用主页入口和活动级官方结果。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().promotion.getCampaignFunnel(
      actor,
      uuidParam(new URL(request.url).searchParams.get("taskId"), "任务编号"),
    ),
});
