// 跳转与到达记录，新的在前。带 taskId 是那条入口的；campaign 是当前活动下全部入口的。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().promotion.listClicks(
      actor,
      uuidParam(new URL(request.url).searchParams.get("taskId"), "任务编号"),
    ),
});
