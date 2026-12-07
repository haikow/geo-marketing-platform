// 推广漏斗：某个 App 推广任务的链路动作、官方结果与分段验收。按普通内容发布的任务如实返回 null
// （不能让统一外壳把它变成 { ok: true }）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    Response.json(
      await getCore().promotion.getFunnel(
        actor,
        uuidParam(new URL(request.url).searchParams.get("taskId"), "任务编号"),
      ),
    ),
});
