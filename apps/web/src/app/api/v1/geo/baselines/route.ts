// 登记联网 AI 的回答基线（带 requestId，重复提交返回同一条记录）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().geo.registerGeoBaseline(actor, body),
});
